#lang racket/base

;; Portable #lang lsl Semantic Passes, World Spec IR Emitter & Deterministic Formatter.
;; Strictly #lang racket/base so both native Racket CS and RacketScript ES6 JS execute it cleanly.

(require "../world.rkt"
         "lexer.rkt"
         "ast.rkt"
         "rules.rkt")

(provide
 compile-ast
 compile-lsl-source
 format-lsl-source)

;; ---------------------------------------------------------------------------
;; Multi-Pass Semantics & World Spec Builder (Pure Functional Collector)
;; ---------------------------------------------------------------------------

(define (compile-ast stmts add-err!)
  (define title-val "")
  (define intro-val "")
  (define subtitle-val "")
  (define default-mode-val "adventure")
  (define default-scope-val #f)
  (define theme-val "sci")
  (define map-title-val "")
  (define soundtrack-val "")
  (define design-val "")
  (define design-css-val "")
  (define companion-prompt-val "")
  (define deploy-surface-val "hybrid")
  (define template-val "")
  (define templates-dir-val "")
  (define template-pack-val "")
  (define splash-target-val #f)
  (define splash-mode-val #f)
  (define splash-err? #f)
  (define slot-overrides-val (hash))
  (define layout-bindings-val (hash))
  (define status-kinds-raw #f)
  (define user-set-subtitle? #f)
  (define user-set-default-mode? #f)
  (define user-set-default-scope? #f)
  (define user-set-theme? #f)
  (define user-set-map-title? #f)
  (define user-set-soundtrack? #f)
  (define user-set-design? #f)
  (define user-set-design-css? #f)
  (define user-set-companion-prompt? #f)
  (define user-set-deploy-surface? #f)
  (define user-set-template? #f)
  (define user-set-templates-dir? #f)
  (define user-set-template-pack? #f)
  (define user-set-splash? #f)
  (define user-set-splash-mode? #f)
  (define user-set-status-kinds? #f)
  (define seen-includes '())
  (define kinds-hash (hasheq))
  (define kind-order-rev '())
  (define kind-props-hash (hasheq))
  (define relations-raw-rev '())
  (define rooms-hash (hasheq))
  (define room-order-rev '())
  (define exits-raw-rev '())
  (define things-hash (hasheq))
  (define thing-order-rev '())
  (define prop-assigns-raw-rev '())
  (define hotspots-raw-rev '())
  (define exit-hotspots-raw-rev '())
  (define initial-room #f)
  (define initial-flags (hasheq))
  (define user-rules-raw-rev '())
  (define include-rules-raw-rev '())
  (define user-understand-raw-rev '())
  (define include-understand-raw-rev '())
  (define trait-decls-raw-rev '())
  (define allow-stmts-raw-rev '())
  (define include-to-decls-raw-rev '())
  (define user-to-decls-raw-rev '())
  (define stage-links-raw-rev '())
  (define transclusions-raw-rev '())
  (define current-room-ctx #f)

  (define (fail-tok t msg)
    (if t
        (add-err! (tok-line t) (tok-col t) msg)
        (add-err! 1 1 msg))
    #f)

  (define (reg-kind! kname parent st-tok)
    (unless (hash-has-key? kinds-hash kname)
      (set! kind-order-rev (cons kname kind-order-rev)))
    (set! kinds-hash (hash-set kinds-hash kname (cons parent st-tok))))

  ;; Built-in root kinds
  (reg-kind! 'thing #f #f)
  (reg-kind! 'content 'thing #f)
  (reg-kind! 'person 'thing #f)
  (reg-kind! 'scenery 'thing #f)
  (reg-kind! 'map 'thing #f)

  ;; Pass 1: Apply Include stdlib fragments as baseline defaults first, then user statements
  ;; (preserving user has-decl modifiers and world properties regardless of statement order).
  (define (walk-includes! stmt-list)
    (define cur stmt-list)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (define stmt (car cur))
           (set! cur (cdr cur))
           (when (eq? (car stmt) 'include-stmt)
             (define inc-name (list-ref stmt 2))
             (define frag-stmts (list-ref stmt 3))
             (unless (member inc-name seen-includes)
               (set! seen-includes (cons inc-name seen-includes))
               (walk-includes! frag-stmts)
               (walk-stmts! frag-stmts inc-name)))
           (inner (+ k 1)))))))

  (define (walk-stmts! stmt-list include-name)
    (define in-include? (if include-name #t #f))
    (define cur stmt-list)
    (run-iterative
     (lambda () (pair? cur))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) (pair? cur))
           (define stmt (car cur))
           (set! cur (cdr cur))
           (define tag (car stmt))
           (cond
             [(eq? tag 'include-stmt) (void)]
             [(eq? tag 'title-stmt)
              (set! title-val (list-ref stmt 2))]
             [(eq? tag 'intro-stmt)
              (set! intro-val (list-ref stmt 2))]
             [(eq? tag 'subtitle-stmt)
              (when (or (not in-include?) (not user-set-subtitle?))
                (set! subtitle-val (list-ref stmt 2))
                (unless in-include? (set! user-set-subtitle? #t)))]
             [(eq? tag 'default-mode-stmt)
              (when (or (not in-include?) (not user-set-default-mode?))
                (set! default-mode-val (list-ref stmt 2))
                (unless in-include? (set! user-set-default-mode? #t)))]
             [(eq? tag 'default-scope-stmt)
              (when (or (not in-include?) (not user-set-default-scope?))
                (set! default-scope-val (list-ref stmt 2))
                (unless in-include? (set! user-set-default-scope? #t)))]
             [(eq? tag 'theme-stmt)
              (when (or (not in-include?) (not user-set-theme?))
                (set! theme-val (list-ref stmt 2))
                (unless in-include? (set! user-set-theme? #t)))]
             [(eq? tag 'map-title-stmt)
              (when (or (not in-include?) (not user-set-map-title?))
                (set! map-title-val (list-ref stmt 2))
                (unless in-include? (set! user-set-map-title? #t)))]
             [(eq? tag 'soundtrack-stmt)
              (when (or (not in-include?) (not user-set-soundtrack?))
                (set! soundtrack-val (list-ref stmt 2))
                (unless in-include? (set! user-set-soundtrack? #t)))]
             [(eq? tag 'design-stmt)
              (define d-css (if (> (length stmt) 3) (list-ref stmt 3) ""))
              (when (or (not in-include?) (not user-set-design?))
                (set! design-val (list-ref stmt 2))
                (when (or (not in-include?) (not user-set-design-css?))
                  (set! design-css-val (if (string? d-css) d-css ""))
                  (unless in-include? (set! user-set-design-css? #t)))
                (unless in-include? (set! user-set-design? #t)))]
             [(eq? tag 'companion-prompt-stmt)
              (when (or (not in-include?) (not user-set-companion-prompt?))
                (set! companion-prompt-val (list-ref stmt 2))
                (unless in-include? (set! user-set-companion-prompt? #t)))]
             [(eq? tag 'template-stmt)
              (when (or (not in-include?) (not user-set-template?))
                (set! template-val (list-ref stmt 2))
                (unless in-include? (set! user-set-template? #t)))]
             [(eq? tag 'templates-live-in-stmt)
              (when (or (not in-include?) (not user-set-templates-dir?))
                (set! templates-dir-val (list-ref stmt 2))
                (unless in-include? (set! user-set-templates-dir? #t)))]
             [(eq? tag 'template-pack-stmt)
              (when (or (not in-include?) (not user-set-template-pack?))
                (set! template-pack-val (list-ref stmt 2))
                (unless in-include? (set! user-set-template-pack? #t)))]
             [(eq? tag 'splash-stmt)
              (define st-tok (list-ref stmt 1))
              (define raw-target (list-ref stmt 2))
              (define raw-mode (list-ref stmt 3))
              (when raw-mode
                (define norm-mode (str-downcase (str-trim raw-mode)))
                (unless (member norm-mode '("once" "always" "guest"))
                  (fail-tok st-tok "Splash mode must be one of: once, always, guest.")
                  (set! splash-err? #t)))
              (when (or (not in-include?) (not user-set-splash?))
                (define trimmed (if (string? raw-target) (str-trim raw-target) ""))
                (set! splash-target-val (if (string=? trimmed "") #f trimmed))
                (when raw-mode
                  (define norm-mode (str-downcase (str-trim raw-mode)))
                  (when (and (member norm-mode '("once" "always" "guest"))
                             (or (not in-include?) (not user-set-splash-mode?)))
                    (set! splash-mode-val norm-mode)
                    (unless in-include? (set! user-set-splash-mode? #t))))
                (unless in-include? (set! user-set-splash? #t)))]
             [(eq? tag 'splash-mode-stmt)
              (define st-tok (list-ref stmt 1))
              (define raw-mode (list-ref stmt 2))
              (define norm-mode (if (string? raw-mode) (str-downcase (str-trim raw-mode)) ""))
              (cond
                [(member norm-mode '("once" "always" "guest"))
                 (when (or (not in-include?) (not user-set-splash-mode?))
                   (set! splash-mode-val norm-mode)
                   (unless in-include? (set! user-set-splash-mode? #t)))]
                [else
                 (fail-tok st-tok "Splash mode must be one of: once, always, guest.")
                 (set! splash-err? #t)])]
             [(eq? tag 'layout-stmt)
              (define lname (list-ref stmt 2))
              (define tname (list-ref stmt 3))
              (when (or (not in-include?) (not (hash-has-key? layout-bindings-val lname)))
                (set! layout-bindings-val (hash-set layout-bindings-val lname tname)))]
             [(eq? tag 'slot-stmt)
              (define sname (list-ref stmt 2))
              (define scontent (list-ref stmt 3))
              (when (or (not in-include?) (not (hash-has-key? slot-overrides-val sname)))
                (set! slot-overrides-val (hash-set slot-overrides-val sname scontent)))]
             [(eq? tag 'deploy-stmt)
              (define surf (list-ref stmt 2))
              (define d-canon (and (> (length stmt) 3) (list-ref stmt 3)))
              (when (or (not in-include?) (not user-set-deploy-surface?))
                (set! deploy-surface-val surf)
                (unless in-include? (set! user-set-deploy-surface? #t))
                (when (and (or (not in-include?) (not user-set-default-mode?))
                           (not user-set-default-mode?))
                  (cond
                    [(string=? surf "web") (set! default-mode-val "browse")]
                    [(string=? surf "game") (set! default-mode-val "adventure")])))
              (when (and d-canon (or (not in-include?) (not user-set-design?)))
                (set! design-val d-canon)
                (unless in-include? (set! user-set-design? #t)))]
             [(eq? tag 'status-shows-stmt)
              (when (or (not in-include?) (not user-set-status-kinds?))
                (set! status-kinds-raw (list (list-ref stmt 1) (list-ref stmt 2)))
                (unless in-include? (set! user-set-status-kinds? #t)))]
             [(eq? tag 'kind-decl)
              (reg-kind! (words->id (list-ref stmt 2))
                         (words->id (list-ref stmt 3))
                         (list-ref stmt 1))]
             [(eq? tag 'has-decl)
              (define kname (words->id (list-ref stmt 2)))
              (define new-props
                (map (lambda (ps)
                       (define base-type (list-ref ps 1))
                       (define pname (normalize-id (list-ref ps 2)))
                       (define req? (and (> (length ps) 3) (list-ref ps 3)))
                       (define uniq? (and (> (length ps) 4) (list-ref ps 4)))
                       (define stored-type (make-prop-type base-type req? uniq?))
                       (prop-def pname stored-type (default-for-prop-type base-type)))
                     (list-ref stmt 3)))
              (set! kind-props-hash
                    (hash-set kind-props-hash
                              kname
                              (merge-kind-prop-defs (hash-ref kind-props-hash kname '()) new-props)))]
             [(eq? tag 'relation-decl)
              (set! relations-raw-rev (cons stmt relations-raw-rev))]
             [(eq? tag 'room-decl)
              (define rid (words->id (list-ref stmt 2)))
              (define rname (words->display (list-ref stmt 2)))
              (define rroute (or (list-ref stmt 3) (string-append "/" (symbol->string rid))))
              (define rlayout (if (> (length stmt) 4) (list-ref stmt 4) ""))
              (define rsection? (and (> (length stmt) 5) (list-ref stmt 5)))
              (unless (hash-has-key? rooms-hash rid)
                (set! room-order-rev (cons rid room-order-rev)))
              (set! current-room-ctx rid)
              ;; #(name route desc backdrop exits-alist hotspots-alist tok soundtrack visual-prompt exit-hotspots-alist layout section? splash-target splash-mode)
              (set! rooms-hash (hash-set rooms-hash rid (vector rname rroute "" "" '() '() (list-ref stmt 1) #f #f '() rlayout rsection? #f #f)))]
             [(eq? tag 'room-exit-stmt)
              (define st-tok (list-ref stmt 1))
              (define w1 (words->id (list-ref stmt 2)))
              (define dir (list-ref stmt 3))
              (define w2 (words->id (list-ref stmt 4)))
              (define dir-first? (list-ref stmt 5))
              (if dir-first?
                  (set! exits-raw-rev (cons (list w1 dir w2 st-tok) exits-raw-rev))
                  (set! exits-raw-rev (cons (list w2 dir w1 st-tok) exits-raw-rev)))]
             [(eq? tag 'prop-assign-stmt)
              (set! prop-assigns-raw-rev
                    (cons (list (words->id (list-ref stmt 3))
                                (normalize-id (list-ref stmt 2))
                                (list-ref stmt 4)
                                (list-ref stmt 1))
                          prop-assigns-raw-rev))]
             [(eq? tag 'hotspot-stmt)
              (set! hotspots-raw-rev
                    (cons (list (words->id (list-ref stmt 2))
                                (list-ref stmt 3)
                                (list-ref stmt 4)
                                (list-ref stmt 5)
                                (list-ref stmt 6)
                                (list-ref stmt 1))
                          hotspots-raw-rev))]
             [(eq? tag 'exit-hotspot-stmt)
              (set! exit-hotspots-raw-rev
                    (cons (list (list-ref stmt 2)
                                (words->id (list-ref stmt 3))
                                (list-ref stmt 4)
                                (list-ref stmt 5)
                                (list-ref stmt 6)
                                (list-ref stmt 7)
                                (list-ref stmt 1))
                          exit-hotspots-raw-rev))]
             [(eq? tag 'thing-decl)
              (define tid (words->id (list-ref stmt 2)))
              (define tname (words->display (list-ref stmt 2)))
              (define kname (words->id (list-ref stmt 3)))
              (define rid (and (list-ref stmt 4) (words->id (list-ref stmt 4))))
              (define prop-inits
                (map (lambda (p) (cons (normalize-id (car p)) (cdr p)))
                     (list-ref stmt 5)))
              (define stdlib-terminal? (equal? include-name "terminal"))
              (unless (hash-has-key? things-hash tid)
                (set! thing-order-rev (cons tid thing-order-rev)))
              ;; #(kind name room-id props-alist desc portable-ov tok visual-prompt stdlib-terminal?)
              (set! things-hash (hash-set things-hash tid (vector kname tname rid prop-inits "" 'unset (list-ref stmt 1) #f stdlib-terminal?)))]
             [(eq? tag 'player-start-room)
              (set! initial-room (words->id (list-ref stmt 2)))]
             [(eq? tag 'player-start-flag)
              (define val (list-ref stmt 2))
              (define flag-sym (normalize-id (list-ref stmt 3)))
              (set! initial-flags (hash-set initial-flags flag-sym val))]
             [(eq? tag 'rule-stmt)
              (if in-include?
                  (set! include-rules-raw-rev (cons stmt include-rules-raw-rev))
                  (set! user-rules-raw-rev (cons stmt user-rules-raw-rev)))]
             [(eq? tag 'understand-stmt)
              (if in-include?
                  (set! include-understand-raw-rev (cons stmt include-understand-raw-rev))
                  (set! user-understand-raw-rev (cons stmt user-understand-raw-rev)))]
             [(eq? tag 'trait-decl)
              (define kname (words->id (list-ref stmt 2)))
              (define st-tok (list-ref stmt 1))
              (unless (hash-has-key? kinds-hash kname)
                (reg-kind! kname 'content st-tok))
              (set! trait-decls-raw-rev (cons stmt trait-decls-raw-rev))]
             [(eq? tag 'allow-stmt)
              (set! allow-stmts-raw-rev (cons stmt allow-stmts-raw-rev))]
             [(eq? tag 'to-decl)
              (if in-include?
                  (set! include-to-decls-raw-rev (cons stmt include-to-decls-raw-rev))
                  (set! user-to-decls-raw-rev (cons stmt user-to-decls-raw-rev)))]
             [(eq? tag 'include-stage-stmt)
              (set! stage-links-raw-rev
                    (cons (list 'include-stage
                                (list-ref stmt 1)
                                (list-ref stmt 2)
                                (list-ref stmt 3)
                                (list-ref stmt 4)
                                (list-ref stmt 5)
                                (list-ref stmt 6)
                                (list-ref stmt 7))
                          stage-links-raw-rev))]
             [(eq? tag 'link-exit-stmt)
              (set! stage-links-raw-rev
                    (cons (list 'link-exit
                                (list-ref stmt 1)
                                (list-ref stmt 2)
                                (list-ref stmt 3)
                                (list-ref stmt 4)
                                (list-ref stmt 5)
                                (list-ref stmt 6)
                                current-room-ctx)
                          stage-links-raw-rev))]
             [(eq? tag 'transclude-stmt)
              (set! transclusions-raw-rev
                    (cons stmt transclusions-raw-rev))]
             [else (void)])
           (inner (+ k 1))))))
    (not splash-err?))

  (walk-includes! stmts)
  (define pass1-ok? (walk-stmts! stmts #f))
  ;; Synthesize implicit root room for web-only worlds or content starter packs with zero explicit rooms/sections
  (when (and pass1-ok? (null? room-order-rev))
    (cond
      [(string=? deploy-surface-val "web")
       (set! room-order-rev (list 'home))
       (set! rooms-hash
             (hash-set rooms-hash
                       'home
                       (vector "Home" "/" "" "" '() '() #f #f #f '() "landing" #t #f #f)))]
      [(member "blog" seen-includes)
       (set! room-order-rev (list 'blog-home))
       (set! rooms-hash
             (hash-set rooms-hash
                       'blog-home
                       (vector "Blog Home" "/" "" "" '() '() #f #f #f '() "landing" #t #f #f)))]
      [(member "wiki" seen-includes)
       (set! room-order-rev (list 'wiki-home))
       (set! rooms-hash
             (hash-set rooms-hash
                       'wiki-home
                       (vector "Wiki Home" "/" "" "" '() '() #f #f #f '() "landing" #t #f #f)))]
      [(member "corporate-site" seen-includes)
       (set! room-order-rev (list 'home))
       (set! rooms-hash
             (hash-set rooms-hash
                       'home
                       (vector "Home" "/" "" "" '() '() #f #f #f '() "landing" #t #f #f)))]))
  ;; Fallback title when omitted
  (when (and pass1-ok? (string=? (str-trim title-val) ""))
    (set! title-val
          (cond
            [(member "blog" seen-includes) "Blog"]
            [(member "wiki" seen-includes) "Wiki"]
            [(member "corporate-site" seen-includes) "Site"]
            [(pair? room-order-rev)
             (vector-ref (hash-ref rooms-hash (car (safe-reverse room-order-rev))) 0)]
            [else ""])))
  (define kind-order (safe-reverse kind-order-rev))
  (define relations-raw (safe-reverse relations-raw-rev))
  (define room-order (safe-reverse room-order-rev))
  (define exits-raw (safe-reverse exits-raw-rev))
  (define prop-assigns-raw (safe-reverse prop-assigns-raw-rev))
  (define hotspots-raw (safe-reverse hotspots-raw-rev))
  (define exit-hotspots-raw (safe-reverse exit-hotspots-raw-rev))
  (define thing-order (safe-reverse thing-order-rev))
  (define rules-raw
    (safe-append (safe-reverse user-rules-raw-rev)
                 (safe-reverse include-rules-raw-rev)))
  (define understand-raw
    (safe-append (safe-reverse user-understand-raw-rev)
                 (safe-reverse include-understand-raw-rev)))
  (define trait-decls-raw (safe-reverse trait-decls-raw-rev))
  (define allow-stmts-raw (safe-reverse allow-stmts-raw-rev))
  (define include-to-decls-raw (safe-reverse include-to-decls-raw-rev))
  (define user-to-decls-raw (safe-reverse user-to-decls-raw-rev))
  (define stage-links-raw (safe-reverse stage-links-raw-rev))
  (define transclusions-raw (safe-reverse transclusions-raw-rev))
  (define versioned-kinds '())
  (define kind-traits-hash (hasheq))

  (define (reg-kind-trait! kname tr)
    (define cur (hash-ref kind-traits-hash kname '()))
    (unless (memq tr cur)
      (set! kind-traits-hash (hash-set kind-traits-hash kname (append cur (list tr))))))

  (define (kind-has-prop-in-chain? kname pname)
    (let loop ([cur kname] [visited '()])
      (cond
        [(or (not cur) (memq cur visited)) #f]
        [(ormap (lambda (pd) (eq? (prop-def-name pd) pname))
                (hash-ref kind-props-hash cur '()))
         #t]
        [else
         (define entry (hash-ref kinds-hash cur #f))
         (loop (and entry (car entry)) (cons cur visited))])))

  (define (apply-trait-defaults!)
    (for-each
     (lambda (td)
       (define kname (words->id (list-ref td 2)))
       (define traits (list-ref td 3))
       (for-each
        (lambda (tr)
          (reg-kind-trait! kname tr)
          (cond
            [(eq? tr 'publishable)
             (define def-props
               (list (prop-def 'slug (make-prop-type 'slug #f #t) "")
                     (prop-def 'published 'boolean #f)))
             (set! kind-props-hash
                   (hash-set kind-props-hash
                             kname
                             (merge-kind-prop-defs/defaults
                              (hash-ref kind-props-hash kname '())
                              def-props
                              (lambda (pn) (kind-has-prop-in-chain? kname pn)))))]
            [(eq? tr 'archivable)
             (define def-props
               (list (prop-def 'archived 'boolean #f)))
             (set! kind-props-hash
                   (hash-set kind-props-hash
                             kname
                             (merge-kind-prop-defs/defaults
                              (hash-ref kind-props-hash kname '())
                              def-props
                              (lambda (pn) (kind-has-prop-in-chain? kname pn)))))]
            [(eq? tr 'versioned)
             (unless (memq kname versioned-kinds)
               (set! versioned-kinds (append versioned-kinds (list kname))))]
            [(eq? tr 'talkable)
             (void)]))
        traits))
     trait-decls-raw)
    #t)

  (define (resolve-kind words tok)
    (define raw (words->id words))
    (cond
      [(hash-has-key? kinds-hash raw) raw]
      [else
       (define sing (singularize-kind-token raw))
       (if (hash-has-key? kinds-hash sing)
           sing
           (fail-tok tok (string-append "Unknown kind: " (words->display words))))]))

  (define (pass-2-kinds!)
    (define kp-ok? #t)
    (define pairs (hasheq->alist kind-props-hash))
    (run-iterative
     (lambda () (and kp-ok? (pair? pairs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) kp-ok? (pair? pairs))
           (define p (car pairs))
           (set! pairs (cdr pairs))
           (unless (hash-has-key? kinds-hash (car p))
             (fail-tok #f (string-append "Properties declared for unknown kind: "
                                         (symbol->string (car p))))
             (set! kp-ok? #f))
           (inner (+ k 1))))))
    (and kp-ok?
         (let ([ks kind-order]
               [acc '()]
               [ok? #t])
           (run-iterative
            (lambda () (and ok? (pair? ks)))
            (lambda ()
              (let inner ([k 0])
                (when (and (< k 16) ok? (pair? ks))
                  (define kn (car ks))
                  (set! ks (cdr ks))
                  (define entry (hash-ref kinds-hash kn))
                  (define parent (car entry))
                  (cond
                    [(and parent (not (hash-has-key? kinds-hash parent)))
                     (fail-tok (cdr entry)
                               (string-append "Unknown parent kind '"
                                              (symbol->string parent)
                                              "' for kind '"
                                              (symbol->string kn) "'"))
                     (set! ok? #f)]
                    [(let cycle-loop ([cur-p parent] [visited (list kn)])
                       (cond
                         [(not cur-p) #f]
                         [(memq cur-p visited) #t]
                         [else
                          (define p-entry (hash-ref kinds-hash cur-p #f))
                          (cycle-loop (and p-entry (car p-entry)) (cons cur-p visited))]))
                     (fail-tok (cdr entry)
                               (string-append "Circular kind inheritance detected for '"
                                              (symbol->string kn) "'."))
                     (set! ok? #f)]
                    [else
                     (set! acc (cons (kind-def kn parent
                                               (hash-ref kind-props-hash kn '())
                                               (hash-ref kind-traits-hash kn '()))
                                     acc))
                     (inner (+ k 1))])))))
           (and ok? (safe-reverse acc)))))

  (define (pass-3-relations!)
    (define rs relations-raw)
    (define acc '())
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? rs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? rs))
           (define r (car rs))
           (set! rs (cdr rs))
           (define rtok (list-ref r 1))
           (define rname (words->id (list-ref r 2)))
           (define c1 (list-ref r 3))
           (define k1 (resolve-kind (list-ref r 4) rtok))
           (define c2 (list-ref r 5))
           (define k2 (resolve-kind (list-ref r 6) rtok))
           (define card
             (cond
               [(and (equal? c1 "one") (equal? c2 "one")) 'one-to-one]
               [(and (equal? c1 "one") (equal? c2 "various")) 'one-to-many]
               [(and (equal? c1 "various") (equal? c2 "one")) 'many-to-one]
               [(and (equal? c1 "various") (equal? c2 "various")) 'many-to-many]
               [else
                (fail-tok rtok "Invalid relation cardinality (expected 'one' or 'various').")]))
           (cond
             [(and k1 k2 card)
              (set! acc (cons (relation-def rname k1 k2 card) acc))
              (inner (+ k 1))]
             [else (set! ok? #f)])))))
    (and ok? (safe-reverse acc)))

  (define (pass-4-prop-assigns! compile-spec)
    (define pas prop-assigns-raw)
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? pas)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? pas))
           (define pa (car pas))
           (set! pas (cdr pas))
           (define tid (list-ref pa 0))
           (define key-sym (list-ref pa 1))
           (define val (list-ref pa 2))
           (define ptok (list-ref pa 3))
           (cond
             [(hash-has-key? rooms-hash tid)
              (define vec (hash-ref rooms-hash tid))
              (cond
                [(eq? key-sym 'description)
                 (if (string? val)
                     (begin (vector-set! vec 2 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room description must be text.") (set! ok? #f)))]
                [(eq? key-sym 'backdrop)
                 (if (string? val)
                     (begin (vector-set! vec 3 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room backdrop must be text.") (set! ok? #f)))]
                [(eq? key-sym 'motif)
                 (if (string? val)
                     (begin
                       (vector-set! vec 3 (if (str-prefix? val "motif:") val (string-append "motif:" val)))
                       (inner (+ k 1)))
                     (begin (fail-tok ptok "Room motif must be text.") (set! ok? #f)))]
                [(eq? key-sym 'route)
                 (if (string? val)
                     (begin (vector-set! vec 1 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room route must be text.") (set! ok? #f)))]
                [(eq? key-sym 'soundtrack)
                 (if (string? val)
                     (begin (vector-set! vec 7 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room soundtrack must be text.") (set! ok? #f)))]
                [(eq? key-sym 'visual-prompt)
                 (if (string? val)
                     (begin (vector-set! vec 8 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Room visual prompt must be text.") (set! ok? #f)))]
                [(eq? key-sym 'layout)
                 (if (string? val)
                     (let ([norm-l (str-downcase (str-trim val))])
                       (if (or (member norm-l registered-builtin-layouts)
                               (hash-has-key? layout-bindings-val norm-l))
                           (begin (vector-set! vec 10 norm-l) (inner (+ k 1)))
                           (begin
                             (fail-tok ptok (string-append "Unknown layout \"" val "\" on room/section '" (symbol->string tid) "'."))
                             (set! ok? #f))))
                     (begin (fail-tok ptok "Room layout must be text.") (set! ok? #f)))]
                [(eq? key-sym 'splash)
                 (define target-raw (if (pair? val) (car val) val))
                 (define inline-mode (and (pair? val) (cdr val)))
                 (cond
                   [(not (string? target-raw))
                    (fail-tok ptok "Room splash target must be text or an entity name.")
                    (set! ok? #f)]
                   [(and inline-mode
                         (or (not (string? inline-mode))
                             (not (member (str-downcase (str-trim inline-mode)) '("once" "always" "guest")))))
                    (fail-tok ptok "Room splash mode must be one of: once, always, guest.")
                    (set! ok? #f)]
                   [else
                    (define trimmed (str-trim target-raw))
                    (vector-set! vec 12 (if (string=? trimmed "") #f trimmed))
                    (when inline-mode
                      (vector-set! vec 13 (str-downcase (str-trim inline-mode))))
                    (inner (+ k 1))])]
                [(eq? key-sym 'splash-mode)
                 (if (and (string? val)
                          (member (str-downcase (str-trim val)) '("once" "always" "guest")))
                     (begin
                       (vector-set! vec 13 (str-downcase (str-trim val)))
                       (inner (+ k 1)))
                     (begin
                       (fail-tok ptok "Room splash mode must be one of: once, always, guest.")
                       (set! ok? #f)))]
                [else
                 (fail-tok ptok (string-append "Unknown room property: "
                                               (symbol->string key-sym)))
                 (set! ok? #f)])]
             [(hash-has-key? things-hash tid)
              (define vec (hash-ref things-hash tid))
              (define kprops (world-kind-properties compile-spec (vector-ref vec 0)))
              (define has-kprop? (ormap (lambda (pd) (eq? (prop-def-name pd) key-sym)) kprops))
              (cond
                [(and (eq? key-sym 'description) (not has-kprop?))
                 (if (string? val)
                     (begin (vector-set! vec 4 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Thing description must be text.") (set! ok? #f)))]
                [(and (eq? key-sym 'portable) (not has-kprop?))
                 (if (boolean? val)
                     (begin (vector-set! vec 5 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Thing portable must be boolean.") (set! ok? #f)))]
                [(and (eq? key-sym 'visual-prompt) (not has-kprop?))
                 (if (string? val)
                     (begin (vector-set! vec 7 val) (inner (+ k 1)))
                     (begin (fail-tok ptok "Thing visual prompt must be text.") (set! ok? #f)))]
                [(and (eq? key-sym 'splash) (pair? val))
                 (fail-tok ptok "Inline 'showing' is only supported on room splash declarations.")
                 (set! ok? #f)]
                [else
                 (when (and (eq? key-sym 'name) (string? val))
                   (vector-set! vec 1 val))
                 (vector-set! vec 3 (append (vector-ref vec 3) (list (cons key-sym val))))
                 (inner (+ k 1))])]
             [(eq? tid 'player)
              (set! initial-flags (hash-set initial-flags key-sym val))
              (inner (+ k 1))]
             [else
              (fail-tok ptok (string-append "Unknown property target: "
                                            (symbol->string tid)))
              (set! ok? #f)])))))
    ok?)

  (define (pass-5-exits-and-hotspots!)
    (define ex-ok? #t)
    (define exs exits-raw)
    (run-iterative
     (lambda () (and ex-ok? (pair? exs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ex-ok? (pair? exs))
           (define ex (car exs))
           (set! exs (cdr exs))
           (define src-id (list-ref ex 0))
           (define dir (list-ref ex 1))
           (define dst-id (list-ref ex 2))
           (define etok (list-ref ex 3))
           (cond
             [(not (hash-has-key? rooms-hash src-id))
              (fail-tok etok (string-append "Unknown room in exit: " (symbol->string src-id)))
              (set! ex-ok? #f)]
             [(not (hash-has-key? rooms-hash dst-id))
              (fail-tok etok (string-append "Unknown room in exit: " (symbol->string dst-id)))
              (set! ex-ok? #f)]
             [else
              (define (add-exit! rvec d dst)
                (define cur (vector-ref rvec 4))
                (unless (assq d cur)
                  (vector-set! rvec 4 (append cur (list (cons d dst))))))
              (add-exit! (hash-ref rooms-hash src-id) dir dst-id)
              (define opp (opposite-dir dir))
              (when opp
                (add-exit! (hash-ref rooms-hash dst-id) opp src-id))
              (inner (+ k 1))])))))
    (define hs-ok? ex-ok?)
    (define hss hotspots-raw)
    (run-iterative
     (lambda () (and hs-ok? (pair? hss)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) hs-ok? (pair? hss))
           (define hs (car hss))
           (set! hss (cdr hss))
           (define tid (list-ref hs 0))
           (define hx (list-ref hs 1))
           (define hy (list-ref hs 2))
           (define hw (list-ref hs 3))
           (define hh (list-ref hs 4))
           (define htok (list-ref hs 5))
           (cond
             [(not (hash-has-key? things-hash tid))
              (fail-tok htok (string-append "Unknown thing in hotspot: " (symbol->string tid)))
              (set! hs-ok? #f)]
             [else
              (define rid (vector-ref (hash-ref things-hash tid) 2))
              (cond
                [(not (and rid (hash-has-key? rooms-hash rid)))
                 (fail-tok htok (string-append "Hotspot thing '" (symbol->string tid) "' is not in a valid room."))
                 (set! hs-ok? #f)]
                [(not (valid-hotspot-bounds? hx hy hw hh))
                 (fail-tok htok "Hotspot bounds must satisfy 0 <= x,y <= 100, w,h > 0, and x+w,y+h <= 100.")
                 (set! hs-ok? #f)]
                [else
                 (define rvec (hash-ref rooms-hash rid))
                 (vector-set! rvec 5
                              (append (vector-ref rvec 5)
                                      (list (cons tid (hotspot-def hx hy hw hh)))))
                 (inner (+ k 1))])])))))
    (define ehs-ok? hs-ok?)
    (define ehs exit-hotspots-raw)
    (run-iterative
     (lambda () (and ehs-ok? (pair? ehs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ehs-ok? (pair? ehs))
           (define eh (car ehs))
           (set! ehs (cdr ehs))
           (define dir-sym (list-ref eh 0))
           (define rid (list-ref eh 1))
           (define ehx (list-ref eh 2))
           (define ehy (list-ref eh 3))
           (define ehw (list-ref eh 4))
           (define ehh (list-ref eh 5))
           (define ehtok (list-ref eh 6))
           (cond
             [(not (hash-has-key? rooms-hash rid))
              (fail-tok ehtok (string-append "Unknown room in exit hotspot: " (symbol->string rid)))
              (set! ehs-ok? #f)]
             [else
              (define rvec (hash-ref rooms-hash rid))
              (cond
                [(not (assq dir-sym (vector-ref rvec 4)))
                 (fail-tok ehtok
                           (string-append "Room '"
                                          (symbol->string rid)
                                          "' has no exit '"
                                          (symbol->string dir-sym)
                                          "'."))
                 (set! ehs-ok? #f)]
                [(not (valid-hotspot-bounds? ehx ehy ehw ehh))
                 (fail-tok ehtok "Exit hotspot bounds must satisfy 0 <= x,y <= 100, w,h > 0, and x+w,y+h <= 100.")
                 (set! ehs-ok? #f)]
                [else
                 (vector-set! rvec 9
                              (append (vector-ref rvec 9)
                                      (list (cons dir-sym (hotspot-def ehx ehy ehw ehh)))))
                 (inner (+ k 1))])])))))
    ehs-ok?)

  (define (ascii-slug-char? c)
    (define code (char->integer c))
    (or (and (>= code 97) (<= code 122))
        (and (>= code 48) (<= code 57))))

  (define (slugify-ascii-kebab s)
    (define low (str-downcase (str-trim s)))
    (define len (string-length low))
    (define i 0)
    (define run-start #f)
    (define need-dash? #f)
    (define chunks '())
    (run-iterative
     (lambda () (< i len))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 32) (< i len))
           (define c (string-ref low i))
           (cond
             [(ascii-slug-char? c)
              (unless run-start
                (when need-dash?
                  (set! chunks (cons "-" chunks))
                  (set! need-dash? #f))
                (set! run-start i))]
             [else
              (when run-start
                (set! chunks (cons (substring low run-start i) chunks))
                (set! run-start #f)
                (set! need-dash? #t))])
           (set! i (+ i 1))
           (inner (+ k 1))))))
    (when run-start
      (set! chunks (cons (substring low run-start len) chunks)))
    (safe-string-append (safe-reverse chunks)))

  (define (derive-unique-slug primary-text fallback-text used-hash)
    (define pslug (slugify-ascii-kebab (if (string? primary-text) primary-text "")))
    (define fslug (slugify-ascii-kebab (if (string? fallback-text) fallback-text "")))
    (define base
      (cond
        [(> (string-length pslug) 0) pslug]
        [(> (string-length fslug) 0) fslug]
        [else "entry"]))
    (cond
      [(not (hash-has-key? used-hash base)) base]
      [else
       (define n 2)
       (define chosen #f)
       (run-iterative
        (lambda () (not chosen))
        (lambda ()
          (define cand (string-append base "-" (number->string n)))
          (if (not (hash-has-key? used-hash cand))
              (set! chosen cand)
              (set! n (+ n 1)))))
       chosen]))

  (define (pass-6-things! compile-spec)
    (define used-slugs (hash))
    (for-each
     (lambda (tid)
       (define vec (hash-ref things-hash tid))
       (define raw-props (vector-ref vec 3))
       (define p-hash (alist->hasheq raw-props))
       (define sv (hash-ref p-hash 'slug #f))
       (when (string? sv)
         (define trimmed (str-downcase (str-trim sv)))
         (when (> (string-length trimmed) 0)
           (set! used-slugs (hash-set used-slugs trimmed #t)))))
     thing-order)
    (define tids thing-order)
    (define acc '())
    (define ok? #t)
    (run-iterative
     (lambda () (and ok? (pair? tids)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) ok? (pair? tids))
           (define tid (car tids))
           (set! tids (cdr tids))
           (define vec (hash-ref things-hash tid))
           (define kname (vector-ref vec 0))
           (define raw-name (vector-ref vec 1))
           (define rid (vector-ref vec 2))
           (define raw-props (vector-ref vec 3))
           (define final-desc (vector-ref vec 4))
           (define portable-ov (vector-ref vec 5))
           (define ttok (vector-ref vec 6))
           (define final-visual-prompt (vector-ref vec 7))
           (cond
             [(not (world-kind-def compile-spec kname))
              (fail-tok ttok (string-append "Unknown kind '" (symbol->string kname) "' for '" (symbol->string tid) "'"))
              (set! ok? #f)]
             [(and rid (not (hash-has-key? rooms-hash rid)))
              (fail-tok ttok (string-append "Unknown room '" (symbol->string rid) "' for '" (symbol->string tid) "'"))
              (set! ok? #f)]
             [else
              (define kprops (world-kind-properties compile-spec kname))
              (define (has-kprop? sym)
                (ormap (lambda (pd) (eq? (prop-def-name pd) sym)) kprops))
              (define clean-props-rev '())
              (define final-portable
                (if (eq? portable-ov 'unset)
                    (default-portable-for-kind? compile-spec kname)
                    portable-ov))
              (for-each
               (lambda (p)
                 (define pk (car p))
                 (define pv (cdr p))
                 (cond
                   [(and (eq? pk 'description) (not (has-kprop? 'description)) (string? pv))
                    (set! final-desc pv)]
                   [(and (eq? pk 'portable) (not (has-kprop? 'portable)) (boolean? pv))
                    (set! final-portable pv)]
                   [(and (eq? pk 'visual-prompt) (not (has-kprop? 'visual-prompt)) (string? pv))
                    (set! final-visual-prompt pv)]
                   [else
                    (set! clean-props-rev (cons p clean-props-rev))]))
               raw-props)
              (define props-with-defaults (alist->hasheq (safe-reverse clean-props-rev)))
              (when (and (has-kprop? 'slug)
                         (not (hash-has-key? props-with-defaults 'slug)))
                (define title-raw (hash-ref props-with-defaults 'title #f))
                (define slug-src
                  (cond
                    [(and (string? title-raw) (> (string-length (str-trim title-raw)) 0)) title-raw]
                    [(and (string? raw-name) (> (string-length (str-trim raw-name)) 0)) raw-name]
                    [else (symbol->string tid)]))
                (define auto-slug (derive-unique-slug slug-src (symbol->string tid) used-slugs))
                (set! used-slugs (hash-set used-slugs auto-slug #t))
                (set! props-with-defaults (hash-set props-with-defaults 'slug auto-slug)))
              (when (and (not (hash-has-key? props-with-defaults 'published))
                         (let ([pub-pd (find-prop-def kprops 'published)])
                           (and pub-pd (eq? (prop-base-type (prop-def-type pub-pd)) 'boolean))))
                (define rroute
                  (if (and rid (hash-has-key? rooms-hash rid))
                      (vector-ref (hash-ref rooms-hash rid) 1)
                      ""))
                (define in-drafts?
                  (and (string? rroute)
                       (str-contains? (str-downcase rroute) "/drafts")))
                (unless in-drafts?
                  (set! props-with-defaults (hash-set props-with-defaults 'published #t))))
              (define-values (validated-props err)
                (validate-props-for-kind compile-spec kname props-with-defaults))
              (cond
                [err
                 (fail-tok ttok err)
                 (set! ok? #f)]
                [else
                 (define prop-name (hash-ref validated-props 'name #f))
                 (define final-name
                   (if (and (string? prop-name) (> (string-length prop-name) 0))
                       prop-name
                       raw-name))
                 (define final-props
                   (if (and (has-kprop? 'name)
                            (string=? (hash-ref validated-props 'name "") ""))
                       (hash-set validated-props 'name final-name)
                       validated-props))
                 (set! acc (cons (thing-inst tid kname final-name rid #f final-props final-desc final-portable final-visual-prompt)
                                 acc))
                 (inner (+ k 1))])])))))
    (and ok? (safe-reverse acc)))

  (define (validate-room-layouts!)
    (define l-ok? #t)
    (for-each
     (lambda (rid)
       (when l-ok?
         (define rvec (hash-ref rooms-hash rid))
         (define rlayout (vector-ref rvec 10))
         (define norm-l (str-downcase (str-trim (if (string? rlayout) rlayout ""))))
         (unless (or (member norm-l registered-builtin-layouts)
                     (hash-has-key? layout-bindings-val norm-l))
           (fail-tok (vector-ref rvec 6)
                     (string-append "Unknown layout \"" rlayout "\" on room/section '" (symbol->string rid) "'."))
           (set! l-ok? #f))))
     room-order)
    l-ok?)

  ;; Place stdlib "terminal"-injected Terminal (when rid = #f) into early-init-room,
  ;; leaving all other rid = #f off-stage quest items unplaced (room-id = #f).
  (define early-init-room
    (cond
      [(and initial-room (hash-has-key? rooms-hash initial-room)) initial-room]
      [(pair? room-order) (car room-order)]
      [else #f]))
  (when early-init-room
    (for-each
     (lambda (tid)
       (define vec (hash-ref things-hash tid #f))
       (when (and vec
                  (not (vector-ref vec 2))
                  (> (vector-length vec) 8)
                  (vector-ref vec 8))
         (vector-set! vec 2 early-init-room)))
     thing-order))

  (define (pass-xanadu-stage-links!)
    (define sl-ok? #t)
    (define acc '())
    (define idx 0)
    (define sls stage-links-raw)
    (run-iterative
     (lambda () (and sl-ok? (pair? sls)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) sl-ok? (pair? sls))
           (define item (car sls))
           (set! sls (cdr sls))
           (set! idx (+ idx 1))
           (define sl-kind (list-ref item 0))
           (define st-tok (list-ref item 1))
           (define sl-id (string->symbol (string-append "stage-link-" (number->string idx))))
           (cond
             [(eq? sl-kind 'include-stage)
              (define handle (list-ref item 2))
              (define site-slug (list-ref item 3))
              (define target-room (list-ref item 4))
              (define mount-route (list-ref item 5))
              (define dir-sym (list-ref item 6))
              (define room-words (list-ref item 7))
              (define from-rid (words->id room-words))
              (cond
                [(not (hash-has-key? rooms-hash from-rid))
                 (fail-tok st-tok (string-append "Unknown room in Include stage: " (symbol->string from-rid)))
                 (set! sl-ok? #f)]
                [else
                 (define rvec (hash-ref rooms-hash from-rid))
                 (define cur-exits (vector-ref rvec 4))
                 (unless (assq dir-sym cur-exits)
                   (vector-set! rvec 4 (append cur-exits (list (cons dir-sym mount-route)))))
                 (set! acc (cons (stage-link-def sl-id 'include-stage dir-sym from-rid mount-route handle site-slug target-room) acc))
                 (inner (+ k 1))])]
             [else
              (define dir-sym (list-ref item 2))
              (define handle (list-ref item 3))
              (define site-slug (list-ref item 4))
              (define target-room (list-ref item 5))
              (define room-words (list-ref item 6))
              (define ctx-room (list-ref item 7))
              (define from-rid (if room-words (words->id room-words) (or ctx-room early-init-room)))
              (cond
                [(not (and from-rid (hash-has-key? rooms-hash from-rid)))
                 (fail-tok st-tok (string-append "Unknown room in Link exit: "
                                                 (if from-rid (symbol->string from-rid) "<none>")))
                 (set! sl-ok? #f)]
                [else
                 (define rvec (hash-ref rooms-hash from-rid))
                 (define cur-exits (vector-ref rvec 4))
                 (define target-ref (string-append "@" handle "/" site-slug "/" target-room))
                 (unless (assq dir-sym cur-exits)
                   (vector-set! rvec 4 (append cur-exits (list (cons dir-sym target-ref)))))
                 (set! acc (cons (stage-link-def sl-id 'link-exit dir-sym from-rid #f handle site-slug target-room) acc))
                 (inner (+ k 1))])])))))
    (and sl-ok? (safe-reverse acc)))

  (define (pass-xanadu-transclusions!)
    (define tr-ok? #t)
    (define acc '())
    (define idx 0)
    (define trs transclusions-raw)
    (run-iterative
     (lambda () (and tr-ok? (pair? trs)))
     (lambda ()
       (let inner ([k 0])
         (when (and (< k 16) tr-ok? (pair? trs))
           (define stmt (car trs))
           (set! trs (cdr trs))
           (set! idx (+ idx 1))
           (define st-tok (list-ref stmt 1))
           (define scope-str (list-ref stmt 2))
           (define handle (list-ref stmt 3))
           (define site-slug (list-ref stmt 4))
           (define ver (list-ref stmt 5))
           (define sha256-str (list-ref stmt 6))
           (define room-words (list-ref stmt 7))
           (define rid (and room-words (words->id room-words)))
           (cond
             [(and room-words (not (hash-has-key? rooms-hash rid)))
              (fail-tok st-tok (string-append "Unknown room in Transclude: " (symbol->string rid)))
              (set! tr-ok? #f)]
             [else
              (define tr-id (string->symbol (string-append "transclude-" (number->string idx))))
              (set! acc (cons (transclusion-ref tr-id scope-str handle site-slug ver sha256-str rid) acc))
              (inner (+ k 1))])))))
    (and tr-ok? (safe-reverse acc)))

  (define traits-ok? (and pass1-ok? (apply-trait-defaults!)))
  (define-values (phrases-hash phrases-ok?)
    (if traits-ok?
        (build-and-validate-phrases! include-to-decls-raw user-to-decls-raw fail-tok)
        (values (hasheq) #f)))
  (define kind-defs (and phrases-ok? (pass-2-kinds!)))
  (define compile-spec
    (and kind-defs
         (world-spec title-val intro-val kind-defs '() '() '() '() #f (hasheq))))
  ;; Place content entities declared without `in <Room>` into early-init-room
  ;; while keeping non-content quest items off-stage (room-id = #f).
  (when (and compile-spec early-init-room)
    (for-each
     (lambda (tid)
       (define vec (hash-ref things-hash tid #f))
       (when (and vec
                  (not (vector-ref vec 2))
                  (world-kind-is-content? compile-spec (vector-ref vec 0)))
         (vector-set! vec 2 early-init-room)))
     thing-order))
  (define rel-defs (and compile-spec (pass-3-relations!)))
  (define pa-ok? (and rel-defs (pass-4-prop-assigns! compile-spec)))
  (define layouts-ok? (and pa-ok? (validate-room-layouts!)))
  (define stage-link-defs (and layouts-ok? (pass-xanadu-stage-links!)))
  (define transclusion-refs (and stage-link-defs (pass-xanadu-transclusions!)))
  (define eh-ok? (and transclusion-refs (pass-5-exits-and-hotspots!)))
  (define thing-insts (and eh-ok? (pass-6-things! compile-spec)))
  (define allow-policies-box (box '()))
  (define rule-defs
    (and thing-insts
         (lower-rules-and-policies! compile-spec rules-raw allow-stmts-raw versioned-kinds
                                    kinds-hash rooms-hash things-hash phrases-hash
                                    resolve-kind fail-tok allow-policies-box)))
  (define understand-defs
    (and rule-defs
         (lower-understand-rules! understand-raw kinds-hash rooms-hash things-hash fail-tok)))
  (define room-defs
    (and understand-defs
         (safe-map (lambda (rid)
                     (define rvec (hash-ref rooms-hash rid))
                     (define r-splash-target (vector-ref rvec 12))
                     (define r-splash-mode (vector-ref rvec 13))
                     (define r-splash
                       (if (and (string? r-splash-target) (not (string=? r-splash-target "")))
                           (hasheq 'target r-splash-target 'mode (or r-splash-mode "once"))
                           #f))
                     (room-def rid
                               (vector-ref rvec 0)
                               (vector-ref rvec 1)
                               (vector-ref rvec 2)
                               (vector-ref rvec 3)
                               (alist->hasheq (vector-ref rvec 4))
                               (alist->hasheq (vector-ref rvec 5))
                               (vector-ref rvec 7)
                               (vector-ref rvec 8)
                               (alist->hasheq (vector-ref rvec 9))
                               (vector-ref rvec 10)
                               (vector-ref rvec 11)
                               r-splash))
                   room-order)))
  (define resolved-status-kinds
    (and room-defs
         (if status-kinds-raw
             (let ([st-tok (car status-kinds-raw)]
                   [kw-list (cadr status-kinds-raw)])
               (let loop-sk ([kws kw-list] [acc '()])
                 (cond
                   [(null? kws) (reverse acc)]
                   [else
                    (define rk (resolve-kind (car kws) st-tok))
                    (and rk (loop-sk (cdr kws) (cons rk acc)))])))
             (let loop-uk ([ks kind-order] [acc '()])
               (cond
                 [(or (null? ks) (= (length acc) 2)) (reverse acc)]
                 [(memq (car ks) '(thing content person scenery map))
                  (loop-uk (cdr ks) acc)]
                 [else
                  (loop-uk (cdr ks) (cons (car ks) acc))])))))
  (define has-content-kind?
    (and compile-spec
         (safe-ormap (lambda (kn)
                       (and (not (eq? kn 'content))
                            (world-kind-is-content? compile-spec kn)))
                     kind-order)))
  (define resolved-default-scope
    (or default-scope-val (if has-content-kind? "all" "room")))
  (define resolved-init-room
    (and resolved-status-kinds
         (cond
           [initial-room
            (if (hash-has-key? rooms-hash initial-room)
                initial-room
                (fail-tok #f (string-append "Player start room not found: "
                                            (symbol->string initial-room))))]
           [(pair? room-order) (car room-order)]
           [else
            (add-err! 1 1 "World must declare at least one room.")
            #f])))
  (define resolved-world-splash
    (if (and (string? splash-target-val) (not (string=? splash-target-val "")))
        (hasheq 'target splash-target-val 'mode (or splash-mode-val "once"))
        #f))
  (and resolved-init-room
       (world-spec title-val
                   intro-val
                   kind-defs
                   rel-defs
                   room-defs
                   thing-insts
                   rule-defs
                   resolved-init-room
                   initial-flags
                   subtitle-val
                   default-mode-val
                   resolved-default-scope
                   theme-val
                   map-title-val
                   soundtrack-val
                   resolved-status-kinds
                   understand-defs
                   design-val
                   companion-prompt-val
                   deploy-surface-val
                   template-val
                   slot-overrides-val
                   layout-bindings-val
                   transclusion-refs
                   stage-link-defs
                   (unbox allow-policies-box)
                   resolved-world-splash
                   templates-dir-val
                   template-pack-val
                   design-css-val)))

;; ---------------------------------------------------------------------------
;; Public Compiler Entry Point
;; ---------------------------------------------------------------------------

(define (compile-lsl-source raw-src)
  (cond
    [(not (string? raw-src))
     (lsl-compile-result #f #f (list (lsl-compile-error 1 1 "Source must be a string.")))]
    [(> (string-length raw-src) MAX-LSL-SOURCE-BYTES)
     (lsl-compile-result #f #f (list (lsl-compile-error 1 1 "Source exceeds maximum size limit (256 KB).")))]
    [(string-has-nul? raw-src)
     (lsl-compile-result #f #f (list (lsl-compile-error 1 1 "Source contains disallowed NUL byte.")))]
    [else
     (define err-box (box '()))
     (define (add-err! line col msg)
       (set-box! err-box (append (unbox err-box) (list (lsl-compile-error line col msg)))))
     (define tokens (lex-lsl raw-src add-err!))
     (when (and (not tokens) (null? (unbox err-box)))
       (add-err! 1 1 "Lexer failed."))
     (define ast (and tokens (parse-tokens tokens add-err!)))
     (when (and tokens (not ast) (null? (unbox err-box)))
       (add-err! 1 1 "Parser failed."))
     (define spec (and ast (compile-ast ast add-err!)))
     (when (and ast (not spec) (null? (unbox err-box)))
       (add-err! 1 1 "Semantic pass failed."))
     (define errors (unbox err-box))
     (if (and spec (null? errors))
         (lsl-compile-result #t spec '())
         (lsl-compile-result #f #f errors))]))

;; ---------------------------------------------------------------------------
;; Deterministic #lang lsl Source Formatter (F12)
;; ---------------------------------------------------------------------------

(struct fmt-item (kind data blank-before? trailing-comment) #:transparent)

(define (fmt-normalize-newlines raw-src)
  (define len (string-length raw-src))
  (define i 0)
  (define span-start 0)
  (define chunks '())
  (define has-cr? #f)
  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (< i len))
         (define ch (string-ref raw-src i))
         (cond
           [(char=? ch #\return)
            (set! has-cr? #t)
            (when (> i span-start)
              (set! chunks (cons (substring raw-src span-start i) chunks)))
            (set! chunks (cons "\n" chunks))
            (if (and (< (+ i 1) len) (char=? (string-ref raw-src (+ i 1)) #\newline))
                (set! i (+ i 2))
                (set! i (+ i 1)))
            (set! span-start i)
            (inner (+ k 1))]
           [else
            (set! i (+ i 1))
            (inner (+ k 1))])))))
  (cond
    [(not has-cr?) raw-src]
    [else
     (when (> len span-start)
       (set! chunks (cons (substring raw-src span-start len) chunks)))
     (safe-string-append (safe-reverse chunks))]))

(define (fmt-trim-right-ws s)
  (define len (string-length s))
  (define end len)
  (run-iterative
   (lambda () (and (> end 0) (let ([c (string-ref s (- end 1))])
                               (or (char=? c #\space) (char=? c #\tab)))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (> end 0)
                  (let ([c (string-ref s (- end 1))])
                    (or (char=? c #\space) (char=? c #\tab))))
         (set! end (- end 1))
         (inner (+ k 1))))))
  (if (= end len) s (substring s 0 end)))

(define (fmt-capitalize-word w)
  (define len (string-length w))
  (if (= len 0)
      w
      (string-append (string-upcase (substring w 0 1))
                     (str-downcase (substring w 1 len)))))

(define (fmt-normalize-directive raw-text)
  (define trimmed (fmt-trim-right-ws raw-text))
  (define parts (str-split-ws trimmed))
  (if (and (= (length parts) 2)
           (string=? (car parts) "#lang")
           (string=? (str-downcase (cadr parts)) "lsl"))
      "#lang lsl"
      trimmed))

(define (fmt-group-raw-items raw-toks)
  (define vec (list->vector raw-toks))
  (define len (vector-length vec))
  (define items '())
  (define nl-count 0)
  (define i 0)

  (run-iterative
   (lambda () (< i len))
   (lambda ()
     (let outer ([step 0])
       (when (and (< step 16) (< i len))
         (define rt (vector-ref vec i))
         (define kind (rtok-kind rt))
         (cond
           [(eq? kind 'NEWLINE)
            (set! nl-count (+ nl-count 1))
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'SPACE)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'DIRECTIVE)
            (set! items (cons (fmt-item 'directive (fmt-normalize-directive (rtok-text rt)) (>= nl-count 2) #f) items))
            (set! nl-count 0)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [(eq? kind 'COMMENT)
            (set! items (cons (fmt-item 'comment (fmt-trim-right-ws (rtok-text rt)) (>= nl-count 2) #f) items))
            (set! nl-count 0)
            (set! i (+ i 1))
            (outer (+ step 1))]
           [else
            (define blank? (>= nl-count 2))
            (define stmt-acc '())
            (define done-stmt? #f)
            (run-iterative
             (lambda () (and (not done-stmt?) (< i len)))
             (lambda ()
               (let sinner ([m 0])
                 (when (and (< m 32) (not done-stmt?) (< i len))
                   (define cur (vector-ref vec i))
                   (define ck (rtok-kind cur))
                   (cond
                     [(memq ck '(SPACE NEWLINE))
                      (set! i (+ i 1))
                      (sinner (+ m 1))]
                     [(eq? ck 'COMMENT)
                      (set! stmt-acc
                            (cons (rtok 'INLINE-COMMENT
                                        (fmt-trim-right-ws (rtok-text cur))
                                        (rtok-line cur)
                                        (rtok-col cur)
                                        #t)
                                  stmt-acc))
                      (set! i (+ i 1))
                      (sinner (+ m 1))]
                     [(eq? ck 'DOT)
                      (set! stmt-acc (cons cur stmt-acc))
                      (set! i (+ i 1))
                      (set! done-stmt? #t)]
                     [else
                      (set! stmt-acc (cons cur stmt-acc))
                      (set! i (+ i 1))
                      (sinner (+ m 1))])))))
            ;; Check for trailing inline comment on the same line after '.'
            (define trailing #f)
            (let skip-sp ()
              (when (and (< i len) (eq? (rtok-kind (vector-ref vec i)) 'SPACE))
                (set! i (+ i 1))
                (skip-sp)))
            (when (and (< i len) (eq? (rtok-kind (vector-ref vec i)) 'COMMENT))
              (set! trailing (fmt-trim-right-ws (rtok-text (vector-ref vec i))))
              (set! i (+ i 1)))
            (set! items (cons (fmt-item 'stmt (safe-reverse stmt-acc) blank? trailing) items))
            (set! nl-count 0)
            (outer (+ step 1))])))))
  (safe-reverse items))

(define (fmt-join-line-tokens toks [cont-indent "  "])
  (define acc '())
  (define prev #f)
  (define cur toks)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define rt (car cur))
         (define kind (rtok-kind rt))
         (define txt (rtok-text rt))
         (define prev-kind (and prev (rtok-kind prev)))
         (define sep
           (cond
             [(not prev) ""]
             [(eq? prev-kind 'INLINE-COMMENT)
              (string-append "\n" cont-indent)]
             [(memq kind '(DOT COLON COMMA RPAREN)) ""]
             [(eq? prev-kind 'LPAREN) ""]
             [(eq? kind 'INLINE-COMMENT) " "]
             [(eq? kind 'LPAREN) (if (eq? prev-kind 'LPAREN) "" " ")]
             [else " "]))
         (unless (string=? sep "")
           (set! acc (cons sep acc)))
         (set! acc (cons txt acc))
         (set! prev rt)
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (safe-string-append (safe-reverse acc)))

(define (fmt-normalize-stmt-tokens stmt-toks)
  (define words-only
    (safe-filter (lambda (rt) (not (eq? (rtok-kind rt) 'INLINE-COMMENT))) stmt-toks))
  (define n (length words-only))
  (define (w-at idx) (if (and (>= idx 0) (< idx n)) (rtok-text (list-ref words-only idx)) ""))
  (define (lw-at idx) (str-downcase (w-at idx)))
  (define (k-at idx) (if (and (>= idx 0) (< idx n)) (rtok-kind (list-ref words-only idx)) #f))

  (define lw0 (lw-at 0))
  (define lw1 (lw-at 1))
  (define lw2 (lw-at 2))
  (define lw3 (lw-at 3))

  (define stmt-cat
    (cond
      [(and (string=? lw0 "templates") (string=? lw1 "live") (string=? lw2 "in") (eq? (k-at 3) 'STRING))
       'templates-live-in]
      [(and (string=? lw0 "template") (string=? lw1 "pack") (string=? lw2 "is") (eq? (k-at 3) 'STRING))
       'template-pack]
      [(and (string=? lw0 "design")
            (string=? lw1 "is")
            (eq? (k-at 2) 'STRING))
       'design-stmt]
      [(and (member lw0 '("title" "intro" "subtitle" "theme" "soundtrack" "template"))
            (string=? (w-at 1) "is")
            (eq? (k-at 2) 'STRING))
       'meta-str]
      [(and (string=? lw0 "splash")
            (string=? lw1 "is")
            (eq? (k-at 2) 'STRING))
       'splash-stmt]
      [(and (string=? lw0 "splash")
            (string=? lw1 "mode")
            (string=? lw2 "is")
            (not (member lw3 '("a" "an" "north" "south" "east" "west"))))
       'splash-mode-stmt]
      [(and (string=? lw0 "layout") (eq? (k-at 1) 'STRING) (string=? lw2 "uses"))
       'layout-stmt]
      [(and (string=? lw0 "slot") (eq? (k-at 1) 'STRING) (string=? lw2 "is"))
       'slot-stmt]
      [(and (string=? lw0 "deploy") (string=? lw1 "as"))
       'meta-two]
      [(and (string=? lw0 "default") (member lw1 '("mode" "scope")) (string=? (w-at 2) "is"))
       'meta-two]
      [(and (string=? lw0 "map") (string=? lw1 "title") (string=? (w-at 2) "is"))
       'meta-two]
      [(and (string=? lw0 "companion") (string=? lw1 "prompt") (string=? (w-at 2) "is"))
       'meta-two]
      [(and (string=? lw0 "status") (string=? lw1 "shows"))
       'status-shows]
      [(and (string=? lw0 "include") (string=? lw1 "stage"))
       'include-stage]
      [(and (string=? lw0 "include") (not (member (w-at 1) '("is" "relates"))))
       'include]
      [(and (string=? lw0 "link") (string=? lw1 "exit"))
       'link-exit]
      [(and (string=? lw0 "transclude") (not (member (w-at 1) '("is" "relates"))))
       'transclude]
      [(and (string=? lw0 "understand") (not (member (w-at 1) '("is" "relates"))))
       'understand]
      [(and (string=? lw0 "every") (string=? lw1 "turn") (member (w-at 2) '("when" ":")))
       'every]
      [(and (string=? lw0 "allow") (not (member (w-at 1) '("is" "relates"))))
       'allow]
      [(and (string=? lw0 "to") (not (member (w-at 1) '("is" "relates"))))
       'to]
      [(and (member lw0 '("before" "after" "check" "instead" "carry" "report"))
            (not (member (w-at 1) '("is" "relates"))))
       'rule]
      [(member (w-at 0) '("A" "An" "a" "an"))
       'a-decl]
      [(member (w-at 0) '("The" "the"))
       'the-stmt]
      [(and (member lw0 hl-exit-dirs-list) (string=? (w-at 1) "of"))
       'dir-exit]
      [else 'general]))

  ;; Collect To params if To statement so they stay verbatim in To body
  (define to-param-set
    (if (eq? stmt-cat 'to)
        (let ([pset (hasheq)] [in-p? #f])
          (let loop ([ts words-only])
            (cond
              [(null? ts) pset]
              [(eq? (rtok-kind (car ts)) 'COLON) pset]
              [(eq? (rtok-kind (car ts)) 'LPAREN) (set! in-p? #t) (loop (cdr ts))]
              [(eq? (rtok-kind (car ts)) 'RPAREN) pset]
              [(and in-p? (eq? (rtok-kind (car ts)) 'WORD))
               (set! pset (hash-set pset (normalize-id (rtok-text (car ts))) #t))
               (loop (cdr ts))]
              [else (loop (cdr ts))])))
        (hasheq)))

  (define (with-text rt new-txt)
    (rtok (rtok-kind rt) new-txt (rtok-line rt) (rtok-col rt) (rtok-closed? rt)))

  ;; State machine over stmt-toks (preserving INLINE-COMMENTs in place)
  (define seen-non-comment 0)
  (define in-body? #f)
  (define body-paren-depth 0)
  (define body-at-effect-head? #f)
  (define body-in-if-cond? #f)
  (define body-eff-kind #f)
  (define in-when? #f)
  (define in-count-cond? #f)
  (define expect-rule-verb? #f)
  (define saw-rule-target-word? #f)
  (define saw-rule-prep? #f)
  (define allow-stage 'roles)
  (define saw-allow-go? #f)
  (define allow-expect-verb? #f)
  (define allow-after-comma? #f)
  (define after-as? #f)
  (define expect-und-verb? #f)
  (define saw-und-target-word? #f)
  (define saw-und-prep? #f)
  (define in-with-props? #f)
  (define with-expect-prop? #f)
  (define is-prop-assign?
    (and (eq? stmt-cat 'the-stmt)
         (not (member (w-at 1) '("player" "hotspot")))
         (or (string=? (w-at 2) "of")
             (and (string=? lw1 "visual") (string=? lw2 "prompt") (string=? (w-at 3) "of"))
             (and (string=? lw1 "splash") (string=? lw2 "mode") (string=? (w-at 3) "of")))))
  (define in-trait-decl? #f)
  (define is-rel-decl?
    (let loop ([ts words-only])
      (cond
        [(null? ts) #f]
        [(and (eq? (rtok-kind (car ts)) 'WORD)
              (string=? (rtok-text (car ts)) "relates"))
         #t]
        [else (loop (cdr ts))])))

  (define (normalize-cond-word idx txt lw)
    (cond
      [(string=? lw "or")
       (set! in-count-cond? #f)
       "or"]
      [(or (string=? txt "and") (string=? txt "is"))
       (set! in-count-cond? #f)
       txt]
      [(string=? lw "player's") "player's"]
      [(and (string=? lw "carries") (> idx 0) (string=? (w-at (- idx 1)) "player"))
       "carries"]
      [(and (string=? lw "count") (string=? (w-at (+ idx 1)) "of"))
       (set! in-count-cond? #t)
       "count"]
      [(and in-count-cond? (string=? lw "inventory") (> idx 0) (string=? (w-at (- idx 1)) "in"))
       "inventory"]
      [(and (member lw '("least" "most")) (> idx 0) (string=? (w-at (- idx 1)) "at"))
       lw]
      [else txt]))

  (define (normalize-allow-target-word idx txt lw)
    (if (and (member lw '("everything" "all" "anything"))
             (or (eq? (k-at (+ idx 1)) 'DOT)
                 (eq? (k-at (+ idx 1)) 'COMMA)
                 (string=? (w-at (+ idx 1)) "and")))
        lw
        txt))

  (define out-rev '())
  (define cur stmt-toks)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define rt (car cur))
         (define kind (rtok-kind rt))
         (define txt (rtok-text rt))
         (cond
           [(eq? kind 'INLINE-COMMENT)
            (set! out-rev (cons rt out-rev))]
           [(eq? kind 'COLON)
            (set! in-body? #t)
            (set! body-paren-depth 0)
            (set! body-at-effect-head? #t)
            (set! body-in-if-cond? #f)
            (set! body-eff-kind #f)
            (set! in-when? #f)
            (set! in-count-cond? #f)
            (set! expect-rule-verb? #f)
            (set! seen-non-comment (+ seen-non-comment 1))
            (set! out-rev (cons rt out-rev))]
           [(not (eq? kind 'WORD))
            (when in-body?
              (cond
                [(eq? kind 'LPAREN)
                 (set! body-paren-depth (+ body-paren-depth 1))
                 (set! body-at-effect-head? #f)]
                [(eq? kind 'RPAREN)
                 (when (> body-paren-depth 0)
                   (set! body-paren-depth (- body-paren-depth 1)))
                 (set! body-at-effect-head? #f)]
                [else
                 (set! body-at-effect-head? #f)]))
            (when (and in-with-props? (memq kind '(STRING NUMBER)))
              (set! with-expect-prop? #f))
            (when (and (eq? stmt-cat 'allow) (eq? allow-stage 'verbs) (eq? kind 'COMMA))
              (set! allow-expect-verb? #t)
              (set! allow-after-comma? #t))
            (set! seen-non-comment (+ seen-non-comment 1))
            (set! out-rev (cons rt out-rev))]
           [else
            (define idx seen-non-comment)
            (set! seen-non-comment (+ seen-non-comment 1))
            (define lw (str-downcase txt))
            (define new-txt
              (cond
                ;; Starter token 0
                [(= idx 0)
                 (cond
                   [(not (eq? stmt-cat 'general))
                    (when (eq? stmt-cat 'rule)
                      (set! expect-rule-verb? #t))
                    (fmt-capitalize-word txt)]
                   [else txt])]
                ;; After ':' body (rule / every / to)
                [in-body?
                 (cond
                   [(and (not body-at-effect-head?)
                         (hash-has-key? to-param-set (normalize-id txt))
                         (not (member txt '("true" "false"))))
                    txt]
                   [(> body-paren-depth 0)
                    txt]
                   [body-at-effect-head?
                    (set! body-at-effect-head? #f)
                    (cond
                      [(string=? lw "if")
                       (set! body-in-if-cond? #t)
                       (set! in-count-cond? #f)
                       (set! body-eff-kind #f)
                       "if"]
                      [(string=? lw "teleport")
                       (set! body-eff-kind 'teleport)
                       "teleport"]
                      [(string=? lw "increase")
                       (set! body-eff-kind 'increase)
                       "increase"]
                      [(string=? lw "decrease")
                       (set! body-eff-kind 'decrease)
                       "decrease"]
                      [(string=? lw "clamp")
                       (set! body-eff-kind 'clamp)
                       "clamp"]
                      [(string=? lw "move")
                       (set! body-eff-kind 'move)
                       "move"]
                      [(member lw '("roll" "remove" "consume" "open"))
                       (set! body-eff-kind #f)
                       lw]
                      [else
                       (set! body-eff-kind #f)
                       txt])]
                   [body-in-if-cond?
                    (cond
                      [(string=? lw "then")
                       (set! body-in-if-cond? #f)
                       (set! in-count-cond? #f)
                       (set! body-at-effect-head? #t)
                       (set! body-eff-kind #f)
                       "then"]
                      [else
                       (normalize-cond-word idx txt lw)])]
                   [(and (eq? body-eff-kind 'clamp-between) (string=? txt "and"))
                    (set! body-eff-kind #f)
                    "and"]
                   [(string=? txt "and")
                    (set! body-at-effect-head? #t)
                    (set! body-eff-kind #f)
                    "and"]
                   [(member lw '("otherwise" "else"))
                    (set! body-at-effect-head? #t)
                    (set! body-eff-kind #f)
                    lw]
                   [(and (eq? body-eff-kind 'teleport) (string=? txt "to"))
                    (set! body-eff-kind 'teleport-to)
                    "to"]
                   [(and (eq? body-eff-kind 'teleport-to) (string=? lw "world"))
                    (set! body-eff-kind #f)
                    "world"]
                   [(and (eq? body-eff-kind 'increase) (string=? lw "up") (string=? (w-at (+ idx 1)) "to"))
                    "up"]
                   [(and (eq? body-eff-kind 'decrease) (string=? lw "down") (string=? (w-at (+ idx 1)) "to"))
                    "down"]
                   [(and (eq? body-eff-kind 'clamp) (string=? lw "between"))
                    (set! body-eff-kind 'clamp-between)
                    "between"]
                   [(and (eq? body-eff-kind 'move) (string=? txt "to"))
                    (set! body-eff-kind 'move-to)
                    "to"]
                   [(and (eq? body-eff-kind 'move-to)
                         (string=? lw "inventory")
                         (or (eq? (k-at (+ idx 1)) 'DOT)
                             (string=? (w-at (+ idx 1)) "and")
                             (member (lw-at (+ idx 1)) '("otherwise" "else"))))
                    (set! body-eff-kind #f)
                    "inventory"]
                   [(string=? lw "player's") "player's"]
                   [else txt])]
                ;; meta-str / splash / meta-two / include / status-shows
                [(eq? stmt-cat 'design-stmt)
                 (cond
                   [(and (= idx 1) (string=? lw "is")) "is"]
                   [(and (= idx 3) (string=? lw "using")) "using"]
                   [else txt])]
                [(eq? stmt-cat 'meta-str) txt]
                [(eq? stmt-cat 'splash-stmt)
                 (cond
                   [(and (= idx 1) (string=? lw "is")) "is"]
                   [(and (= idx 3) (string=? lw "showing")) "showing"]
                   [(and (= idx 4) (string=? (lw-at 3) "showing")
                         (member lw '("once" "always" "guest")))
                    lw]
                   [else txt])]
                [(eq? stmt-cat 'splash-mode-stmt)
                 (cond
                   [(and (= idx 1) (string=? lw "mode")) "mode"]
                   [(and (= idx 2) (string=? lw "is")) "is"]
                   [(and (= idx 3) (member lw '("once" "always" "guest"))) lw]
                   [else txt])]
                [(eq? stmt-cat 'layout-stmt)
                 (cond
                   [(and (= idx 2) (string=? lw "uses")) "uses"]
                   [(and (= idx 3) (string=? lw "template")) "template"]
                   [else txt])]
                [(eq? stmt-cat 'templates-live-in)
                 (cond
                   [(and (= idx 1) (string=? lw "live")) "live"]
                   [(and (= idx 2) (string=? lw "in")) "in"]
                   [else txt])]
                [(eq? stmt-cat 'template-pack)
                 (cond
                   [(and (= idx 1) (string=? lw "pack")) "pack"]
                   [(and (= idx 2) (string=? lw "is")) "is"]
                   [else txt])]
                [(eq? stmt-cat 'slot-stmt)
                 (if (and (= idx 2) (string=? lw "is")) "is" txt)]
                [(eq? stmt-cat 'meta-two)
                 (if (and (= idx 1) (member lw '("mode" "scope" "title" "prompt"))) lw txt)]
                [(eq? stmt-cat 'status-shows)
                 (if (and (= idx 1) (string=? lw "shows")) "shows" txt)]
                [(eq? stmt-cat 'include) txt]
                [(eq? stmt-cat 'include-stage)
                 (cond
                   [(and (= idx 1) (string=? lw "stage")) "stage"]
                   [(member lw '("at" "of")) lw]
                   [(and (> idx 2) (string=? (lw-at (- idx 1)) "at")) txt]
                   [(and (member lw hl-exit-dirs-list)
                         (string=? (lw-at (+ idx 1)) "of"))
                    lw]
                   [else txt])]
                [(eq? stmt-cat 'link-exit)
                 (cond
                   [(and (= idx 1) (string=? lw "exit")) "exit"]
                   [(and (= idx 2) (member lw hl-exit-dirs-list)) lw]
                   [(member lw '("to" "of")) lw]
                   [else txt])]
                [(eq? stmt-cat 'transclude)
                 (cond
                   [(and (member lw '("kinds" "room"))
                         (string=? (lw-at (+ idx 1)) "from"))
                    lw]
                   [(member lw '("from" "sha256" "in")) lw]
                   [else txt])]
                ;; Allow clause
                [(eq? stmt-cat 'allow)
                 (cond
                   [(eq? allow-stage 'roles)
                    (cond
                      [(string=? txt "to")
                       (set! allow-stage 'verbs)
                       (set! allow-expect-verb? #t)
                       (set! allow-after-comma? #f)
                       "to"]
                      [(string=? txt "and") "and"]
                      [(member lw (cons "super" hl-role-words-list)) lw]
                      [else txt])]
                   [(eq? allow-stage 'verbs)
                    (cond
                      [allow-expect-verb?
                       (cond
                         [(and allow-after-comma? (string=? txt "and"))
                          (set! allow-after-comma? #f)
                          "and"]
                         [(member lw hl-allow-verb-words-list)
                          (set! allow-expect-verb? #f)
                          (set! allow-after-comma? #f)
                          (when (member lw hl-allow-go-verbs-list)
                            (set! saw-allow-go? #t))
                          lw]
                         [else
                          (set! allow-expect-verb? #f)
                          (set! allow-after-comma? #f)
                          (set! allow-stage 'targets)
                          (normalize-allow-target-word idx txt lw)])]
                      [(and (string=? txt "and")
                            (eq? (k-at (+ idx 1)) 'WORD)
                            (member (lw-at (+ idx 1)) hl-allow-verb-words-list))
                       (set! allow-expect-verb? #t)
                       (set! allow-after-comma? #f)
                       "and"]
                      [(and saw-allow-go? (string=? txt "to"))
                       (set! allow-stage 'targets)
                       "to"]
                      [else
                       (set! allow-stage 'targets)
                       (normalize-allow-target-word idx txt lw)])]
                   [else
                    (normalize-allow-target-word idx txt lw)])]
                ;; Understand clause
                [(eq? stmt-cat 'understand)
                 (cond
                   [(and (not after-as?) (string=? lw "as"))
                    (set! after-as? #t)
                    (set! expect-und-verb? #t)
                    "as"]
                   [after-as?
                    (cond
                      [(and expect-und-verb? (understand-known-verb? txt))
                       (set! expect-und-verb? #f)
                       lw]
                      [(and (not expect-und-verb?)
                            saw-und-target-word?
                            (not saw-und-prep?)
                            (or (string=? lw "about")
                                (member txt '("to" "on" "with" "at" "from" "in"))))
                       (set! saw-und-prep? #t)
                       (if (string=? lw "about") "about" txt)]
                      [else
                       (set! expect-und-verb? #f)
                       (set! saw-und-target-word? #t)
                       txt])]
                   [else txt])]
                ;; To header
                [(eq? stmt-cat 'to) txt]
                ;; Every turn header
                [(eq? stmt-cat 'every)
                 (cond
                   [(and (= idx 1) (string=? lw "turn")) "turn"]
                   [(string=? txt "when")
                    (set! in-when? #t)
                    (set! in-count-cond? #f)
                    "when"]
                   [in-when? (normalize-cond-word idx txt lw)]
                   [else txt])]
                ;; Rule header (Before / Check / Instead / Carry out / Report)
                [(eq? stmt-cat 'rule)
                 (cond
                   [(and (= idx 1) (string=? lw0 "instead") (string=? lw "of")) "of"]
                   [(and (= idx 1) (string=? lw0 "carry") (string=? lw "out")) "out"]
                   [expect-rule-verb?
                    (set! expect-rule-verb? #f)
                    lw]
                   [(string=? txt "when")
                    (set! in-when? #t)
                    (set! in-count-cond? #f)
                    "when"]
                   [in-when? (normalize-cond-word idx txt lw)]
                   [(and saw-rule-target-word?
                         (not saw-rule-prep?)
                         (or (string=? lw "about")
                             (member txt '("to" "on" "with" "at" "from" "in"))))
                    (set! saw-rule-prep? #t)
                    (if (string=? lw "about") "about" txt)]
                   [else
                    (set! saw-rule-target-word? #t)
                    txt])]
                ;; A/An kind/has/trait decl
                [(eq? stmt-cat 'a-decl)
                 (cond
                   [(and (string=? txt "is") (not (member (w-at (+ idx 1)) '("a" "an"))))
                    (set! in-trait-decl? #t)
                    "is"]
                   [in-trait-decl?
                    (if (member lw hl-traits-list) lw txt)]
                   [else txt])]
                ;; The ... statements
                [(eq? stmt-cat 'the-stmt)
                 (cond
                   [(and (= idx 1)
                         (string=? lw "exit")
                         (member (lw-at 2) hl-exit-dirs-list)
                         (string=? (w-at 3) "of"))
                    "exit"]
                   [(and (= idx 2)
                         (string=? lw1 "exit")
                         (member lw hl-exit-dirs-list)
                         (string=? (w-at 3) "of"))
                    lw]
                   [(and is-prop-assign?
                         (= idx 1)
                         (string=? lw1 "visual")
                         (string=? lw2 "prompt"))
                    "visual"]
                   [(and is-prop-assign?
                         (= idx 2)
                         (string=? lw1 "visual")
                         (string=? lw2 "prompt"))
                    "prompt"]
                   [(and is-prop-assign?
                         (= idx 1)
                         (string=? lw1 "splash")
                         (string=? lw2 "mode"))
                    "splash"]
                   [(and is-prop-assign?
                         (= idx 2)
                         (string=? lw1 "splash")
                         (string=? lw2 "mode"))
                    "mode"]
                   [(and is-prop-assign?
                         (string=? lw1 "splash")
                         (string=? lw2 "of")
                         (string=? lw "showing")
                         (= (+ idx 2) (- n 1))
                         (eq? (k-at (- n 1)) 'DOT))
                    "showing"]
                   [(and is-prop-assign?
                         (string=? lw1 "splash")
                         (string=? lw2 "of")
                         (= idx (- n 2))
                         (string=? (lw-at (- idx 1)) "showing")
                         (member lw '("once" "always" "guest")))
                    lw]
                   [(and is-prop-assign?
                         (string=? lw1 "splash")
                         (string=? lw2 "mode")
                         (= idx (- n 2))
                         (member lw '("once" "always" "guest")))
                    lw]
                   [else txt])]
                ;; Dir of Room is Room2 & Relations stay verbatim after starter
                [(or (eq? stmt-cat 'dir-exit) is-rel-decl?) txt]
                ;; General Room/Thing declarations: only normalize 'visual prompt' in 'with' prop init
                [else
                 (cond
                   [(and in-with-props? with-expect-prop?)
                    (cond
                      [(and (string=? lw "visual") (string=? (lw-at (+ idx 1)) "prompt"))
                       "visual"]
                      [(and (> idx 0)
                            (string=? (lw-at (- idx 1)) "visual")
                            (string=? lw "prompt"))
                       (set! with-expect-prop? #f)
                       "prompt"]
                      [else
                       (set! with-expect-prop? #f)
                       txt])]
                   [(string=? txt "with")
                    (set! in-with-props? #t)
                    (set! with-expect-prop? #t)
                    "with"]
                   [(and in-with-props? (string=? txt "and"))
                    (set! with-expect-prop? #t)
                    "and"]
                   [else txt])]))
            (set! out-rev (cons (with-text rt new-txt) out-rev))])
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (values (safe-reverse out-rev) (memq stmt-cat '(rule every to))))

(define (fmt-split-body-effects body-toks)
  (define effects '())
  (define cur-eff '())
  (define paren-depth 0)
  (define at-eff-head? #t)
  (define in-if-cond? #f)
  (define in-clamp? #f)
  (define in-clamp-between? #f)
  (define has-inline-comment? #f)
  (define colon-comments '())
  (define seen-eff-tok? #f)

  (define cur body-toks)
  (run-iterative
   (lambda () (pair? cur))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 32) (pair? cur))
         (define rt (car cur))
         (define kind (rtok-kind rt))
         (define txt (rtok-text rt))
         (cond
           [(eq? kind 'INLINE-COMMENT)
            (set! has-inline-comment? #t)
            (if (not seen-eff-tok?)
                (set! colon-comments (cons rt colon-comments))
                (set! cur-eff (cons rt cur-eff)))]
           [(eq? kind 'LPAREN)
            (set! seen-eff-tok? #t)
            (set! at-eff-head? #f)
            (set! paren-depth (+ paren-depth 1))
            (set! cur-eff (cons rt cur-eff))]
           [(eq? kind 'RPAREN)
            (set! seen-eff-tok? #t)
            (set! at-eff-head? #f)
            (when (> paren-depth 0)
              (set! paren-depth (- paren-depth 1)))
            (set! cur-eff (cons rt cur-eff))]
           [(and (eq? kind 'WORD) (= paren-depth 0))
            (set! seen-eff-tok? #t)
            (define lw (str-downcase txt))
            (cond
              [at-eff-head?
               (set! at-eff-head? #f)
               (when (string=? lw "if")
                 (set! in-if-cond? #t))
               (when (string=? lw "clamp")
                 (set! in-clamp? #t))
               (set! cur-eff (cons rt cur-eff))]
              [in-if-cond?
               (when (string=? lw "then")
                 (set! in-if-cond? #f)
                 (set! at-eff-head? #t))
               (set! cur-eff (cons rt cur-eff))]
              [(and in-clamp? (string=? lw "between"))
               (set! in-clamp? #f)
               (set! in-clamp-between? #t)
               (set! cur-eff (cons rt cur-eff))]
              [(and (string=? txt "and") in-clamp-between?)
               (set! in-clamp-between? #f)
               (set! cur-eff (cons rt cur-eff))]
              [(string=? txt "and")
               (set! in-clamp? #f)
               (set! in-clamp-between? #f)
               (set! at-eff-head? #t)
               ;; Check if immediate next token in cur is INLINE-COMMENT (attach to this effect's 'and' line)
               (define post-and-comment #f)
               (when (and (pair? (cdr cur)) (eq? (rtok-kind (cadr cur)) 'INLINE-COMMENT))
                 (set! post-and-comment (cadr cur))
                 (set! has-inline-comment? #t)
                 (set! cur (cdr cur)))
               (set! effects (cons (cons (safe-reverse cur-eff) post-and-comment) effects))
               (set! cur-eff '())]
              [(member lw '("otherwise" "else"))
               (set! in-clamp? #f)
               (set! in-clamp-between? #f)
               (set! at-eff-head? #t)
               (set! cur-eff (cons rt cur-eff))]
              [else
               (set! cur-eff (cons rt cur-eff))])]
           [else
            (set! seen-eff-tok? #t)
            (set! at-eff-head? #f)
            (set! cur-eff (cons rt cur-eff))])
         (set! cur (cdr cur))
         (inner (+ k 1))))))
  (when (or (pair? cur-eff) (null? effects))
    (set! effects (cons (cons (safe-reverse cur-eff) #f) effects)))
  (values (safe-reverse colon-comments) (safe-reverse effects) has-inline-comment?))

(define (fmt-drop-trailing-body-comment norm-toks)
  ;; Remove the single INLINE-COMMENT immediately preceding the final DOT
  (define rev (safe-reverse norm-toks))
  (if (and (pair? rev)
           (eq? (rtok-kind (car rev)) 'DOT)
           (pair? (cdr rev))
           (eq? (rtok-kind (cadr rev)) 'INLINE-COMMENT))
      (safe-reverse (cons (car rev) (cddr rev)))
      norm-toks))

(define (fmt-format-stmt stmt-toks trailing-comment)
  (define-values (norm-toks has-colon-stmt?) (fmt-normalize-stmt-tokens stmt-toks))
  (define colon-split
    (if has-colon-stmt?
        (let loop ([ts norm-toks] [hdr '()])
          (cond
            [(null? ts) #f]
            [(eq? (rtok-kind (car ts)) 'COLON)
             (cons (safe-reverse (cons (car ts) hdr)) (cdr ts))]
            [else (loop (cdr ts) (cons (car ts) hdr))]))
        #f))
  (define eff-trailing trailing-comment)
  (define base-str
    (cond
      [(not colon-split)
       (fmt-join-line-tokens norm-toks)]
      [else
       (define hdr-toks (car colon-split))
       (define rest-toks (cdr colon-split))
       ;; Strip final DOT from rest-toks
       (define body-without-dot
         (let ([rev (safe-reverse rest-toks)])
           (if (and (pair? rev) (eq? (rtok-kind (car rev)) 'DOT))
               (safe-reverse (cdr rev))
               rest-toks)))
       (define-values (colon-comments effects has-inline-comment?)
         (fmt-split-body-effects body-without-dot))
       (define n-eff (length effects))
       ;; If < 3 effects and the only body inline comment is right before '.', hoist it past '.' so Pass 1 === Pass 2
       (define single-end-body-cmt
         (and (< n-eff 3)
              (null? colon-comments)
              (let ([rb (safe-reverse body-without-dot)])
                (and (pair? rb)
                     (eq? (rtok-kind (car rb)) 'INLINE-COMMENT)
                     (not (ormap (lambda (rt) (eq? (rtok-kind rt) 'INLINE-COMMENT)) (cdr rb)))
                     (car rb)))))
       (cond
         [(and (< n-eff 3) (not has-inline-comment?))
          (fmt-join-line-tokens norm-toks)]
         [single-end-body-cmt
          (set! eff-trailing
                (if trailing-comment
                    (string-append (rtok-text single-end-body-cmt) " " trailing-comment)
                    (rtok-text single-end-body-cmt)))
          (fmt-join-line-tokens (fmt-drop-trailing-body-comment norm-toks))]
         [else
          (define hdr-str
            (fmt-join-line-tokens (safe-append hdr-toks colon-comments)))
          (define line-chunks (list hdr-str))
          (let loop-e ([es effects])
            (when (pair? es)
              (define e-pair (car es))
              (define e-toks (car e-pair))
              (define e-cmt (cdr e-pair))
              (define last? (null? (cdr es)))
              ;; Strip all consecutive trailing INLINE-COMMENT tokens from e-toks
              (define-values (clean-e-toks end-cmts)
                (let loop-end ([r (safe-reverse e-toks)] [cmts '()])
                  (if (and (pair? r) (eq? (rtok-kind (car r)) 'INLINE-COMMENT))
                      (loop-end (cdr r) (cons (rtok-text (car r)) cmts))
                      (values (safe-reverse r) cmts))))
              (define eff-core (fmt-join-line-tokens clean-e-toks "  "))
              (define end-cmt-count (length end-cmts))
              (cond
                [(and (= end-cmt-count 1)
                      (not e-cmt)
                      (not (and last? trailing-comment)))
                 (define end-cmt (car end-cmts))
                 (set! line-chunks
                       (cons (string-append "\n  " eff-core (if last? "." " and") " " end-cmt)
                             line-chunks))]
                [(> end-cmt-count 0)
                 (define cmt-lines
                   (safe-string-append
                    (safe-map (lambda (c) (string-append "\n  " c)) end-cmts)))
                 (define end-line
                   (string-append "\n  "
                                  (if last? "." "and")
                                  (if e-cmt (string-append " " (rtok-text e-cmt)) "")))
                 (set! line-chunks
                       (cons (string-append "\n  " eff-core cmt-lines end-line)
                             line-chunks))]
                [else
                 (define line-end (if last? "." " and"))
                 (define cmt-str
                   (if e-cmt (string-append " " (rtok-text e-cmt)) ""))
                 (set! line-chunks
                       (cons (string-append "\n  " eff-core line-end cmt-str) line-chunks))])
              (loop-e (cdr es))))
          (safe-string-append (safe-reverse line-chunks))])]))
  (if eff-trailing
      (string-append base-str " " eff-trailing)
      base-str))

(define (format-lsl-source raw-src)
  (cond
    [(not (string? raw-src))
     (lsl-format-result #f #f (list (lsl-compile-error 1 1 "Source must be a string.")))]
    [(> (string-length raw-src) MAX-LSL-SOURCE-BYTES)
     (lsl-format-result #f #f (list (lsl-compile-error 1 1 "Source exceeds maximum size limit (256 KB).")))]
    [(string-has-nul? raw-src)
     (lsl-format-result #f #f (list (lsl-compile-error 1 1 "Source contains disallowed NUL byte.")))]
    [else
     (define norm-src (fmt-normalize-newlines raw-src))
     (define err-box (box '()))
     (define (add-err! line col msg)
       (set-box! err-box (append (unbox err-box) (list (lsl-compile-error line col msg)))))
     (define tokens (lex-lsl norm-src add-err!))
     (when (and (not tokens) (null? (unbox err-box)))
       (add-err! 1 1 "Lexer failed."))
     (define ast (and tokens (parse-tokens tokens add-err!)))
     (when (and tokens (not ast) (null? (unbox err-box)))
       (add-err! 1 1 "Parser failed."))
     (define errors (unbox err-box))
     (cond
       [(or (not tokens) (not ast) (pair? errors))
        (lsl-format-result #f #f errors)]
       [else
        (define raw-toks (lex-lsl-lossless-raw norm-src))
        (define items (fmt-group-raw-items raw-toks))
        (cond
          [(null? items)
           (lsl-format-result #t "" '())]
          [else
           (define out-chunks '())
           (define prev-kind #f)
           (define cur items)
           (run-iterative
            (lambda () (pair? cur))
            (lambda ()
              (let inner ([k 0])
                (when (and (< k 16) (pair? cur))
                  (define it (car cur))
                  (define kind (fmt-item-kind it))
                  (define blank-before? (fmt-item-blank-before? it))
                  (define sep
                    (cond
                      [(not prev-kind) ""]
                      [(eq? prev-kind 'directive) "\n\n"]
                      [(and (eq? kind 'comment) (eq? prev-kind 'stmt)) "\n\n"]
                      [blank-before? "\n\n"]
                      [else "\n"]))
                  (define rendered
                    (cond
                      [(or (eq? kind 'directive) (eq? kind 'comment))
                       (fmt-item-data it)]
                      [else
                       (fmt-format-stmt (fmt-item-data it) (fmt-item-trailing-comment it))]))
                  (set! out-chunks (cons rendered (cons sep out-chunks)))
                  (set! prev-kind kind)
                  (set! cur (cdr cur))
                  (inner (+ k 1))))))
           (set! out-chunks (cons "\n" out-chunks))
           (lsl-format-result #t (safe-string-append (safe-reverse out-chunks)) '())])])]))
