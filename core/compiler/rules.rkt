#lang racket/base

;; Portable #lang lsl Rulebook, Policy, Understand & Phrase Parsing and Lowering.
;; Strictly #lang racket/base so both native Racket CS and RacketScript ES6 JS execute it cleanly.

(require "../world.rkt"
         "lexer.rkt"
         "ast.rkt")

(provide
 parse-tokens
 phrase-prefix-match
 parse-call-args
 build-and-validate-phrases!
 lower-num-operand
 lower-rules-and-policies!
 lower-understand-rules!)

;; ---------------------------------------------------------------------------
;; Conditions, Effects, Rulebooks, Allow Policies, Understand & To Phrases
;; ---------------------------------------------------------------------------

(define (parse-num-operand! ps)
  (cond
    [(ps-peek-is? ps 'NUMBER)
     (tok-val (ps-consume! ps))]
    [(and (ps-peek-is? ps 'TARGET_POS) (token-prop-name? (ps-peek ps 1)))
     (ps-consume! ps)
     (let ([ptok (ps-consume! ps)])
       (list 'prop-ref (prop-name-str ptok)))]
    [(and (token-prop-name? (ps-peek ps 0)) (ps-peek-is? ps 'OF 1) (ps-peek-is? ps 'TARGET 2))
     (let ([ptok (ps-consume! ps)])
       (ps-consume! ps)
       (ps-consume! ps)
       (list 'prop-ref (prop-name-str ptok)))]
    [(and (ps-peek-is? ps 'THE 0) (ps-peek-word-ci? ps 1 "player's") (token-prop-name? (ps-peek ps 2)))
     (ps-consume! ps)
     (ps-consume! ps)
     (let ([ftok (ps-consume! ps)])
       (list 'flag-ref (prop-name-str ftok)))]
    [(and (ps-peek-word-ci? ps 0 "player's") (token-prop-name? (ps-peek ps 1)))
     (ps-consume! ps)
     (let ([ftok (ps-consume! ps)])
       (list 'flag-ref (prop-name-str ftok)))]
    [(and (ps-peek-is? ps 'WORD)
          (split-possessive-word (tok-val (ps-peek ps 0)))
          (token-prop-name? (ps-peek ps 1)))
     (let* ([otok (ps-consume! ps)]
            [owner-str (split-possessive-word (tok-val otok))]
            [ptok (ps-consume! ps)])
       (list 'thing-prop-ref-raw (list owner-str) (prop-name-str ptok)))]
    [(ps-in-to-param? ps (ps-peek ps))
     (list 'param-ref (normalize-id (tok-val (ps-consume! ps))))]
    [else
     (ps-fail-at ps (ps-peek ps) "Expected number or 'target's <prop>' operand.")]))

(define (parse-cmp-rhs! ps)
  (cond
    [(and (ps-peek-is? ps 'GREATER) (ps-peek-is? ps 'THAN 1))
     (ps-consume! ps)
     (ps-consume! ps)
     (let ([rhs (parse-num-operand! ps)])
       (values 'gt rhs (and rhs #t)))]
    [(and (ps-peek-is? ps 'LESS) (ps-peek-is? ps 'THAN 1))
     (ps-consume! ps)
     (ps-consume! ps)
     (let ([rhs (parse-num-operand! ps)])
       (values 'lt rhs (and rhs #t)))]
    [(and (ps-peek-is? ps 'AT) (ps-peek-word-ci? ps 1 "least"))
     (ps-consume! ps)
     (ps-consume! ps)
     (let ([rhs (parse-num-operand! ps)])
       (values 'gte rhs (and rhs #t)))]
    [(and (ps-peek-is? ps 'AT) (ps-peek-word-ci? ps 1 "most"))
     (ps-consume! ps)
     (ps-consume! ps)
     (let ([rhs (parse-num-operand! ps)])
       (values 'lte rhs (and rhs #t)))]
    [else
     (let-values ([(val ok?) (ps-parse-to-param-literal! ps)])
       (values 'eq val ok?))]))

(define (parse-prop-cond-after-name! ps pname)
  (and (ps-expect! ps 'IS "Expected 'is' after target's property.")
       (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)])
         (let-values ([(op rhs ok?) (parse-cmp-rhs! ps)])
           (and ok?
                (let ([node
                       (cond
                         [(eq? op 'gt) (list 'cond-prop-gt pname rhs)]
                         [(eq? op 'lt) (list 'cond-prop-lt pname rhs)]
                         [(eq? op 'gte) (list 'cond-prop-gte pname rhs)]
                         [(eq? op 'lte) (list 'cond-prop-lte pname rhs)]
                         [else (list 'cond-prop-is pname rhs)])])
                  (if neg? (list 'cond-not node) node)))))))

(define (parse-thing-prop-cond-after-name! ps owner-str pname)
  (and (ps-expect! ps 'IS "Expected 'is' after property.")
       (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)])
         (let-values ([(op rhs ok?) (parse-cmp-rhs! ps)])
           (and ok?
                (let ([node (list 'cond-thing-prop owner-str pname op rhs)])
                  (if neg? (list 'cond-not node) node)))))))

(define (parse-cond-atom! ps)
  (cond
    [(ps-peek-is? ps 'TARGET_POS)
     (ps-consume! ps)
     (let ([ftok (ps-peek ps)])
       (if (not (token-prop-name? ftok))
           (ps-fail-at ps ftok "Expected property name after target's.")
           (begin
             (ps-consume! ps)
             (parse-prop-cond-after-name! ps (prop-name-str ftok)))))]
    [(and (ps-peek-is? ps 'WORD)
          (split-possessive-word (tok-val (ps-peek ps 0)))
          (not (string=? (str-downcase (tok-val (ps-peek ps 0))) "player's"))
          (token-prop-name? (ps-peek ps 1)))
     (let* ([otok (ps-consume! ps)]
            [owner-str (split-possessive-word (tok-val otok))]
            [ptok (ps-consume! ps)])
       (parse-thing-prop-cond-after-name! ps owner-str (prop-name-str ptok)))]
    [(and (token-prop-name? (ps-peek ps 0)) (ps-peek-is? ps 'OF 1) (ps-peek-is? ps 'TARGET 2))
     (let ([ftok (ps-consume! ps)])
       (ps-consume! ps) ; OF
       (ps-consume! ps) ; TARGET
       (parse-prop-cond-after-name! ps (prop-name-str ftok)))]
    [(and (ps-peek-is? ps 'THE 0)
          (not (ps-peek-word-ci? ps 1 "player's"))
          (token-prop-name? (ps-peek ps 1))
          (ps-peek-is? ps 'OF 2)
          (ps-peek-is? ps 'TARGET 3))
     (ps-consume! ps) ; THE
     (let ([ftok (ps-consume! ps)])
       (ps-consume! ps) ; OF
       (ps-consume! ps) ; TARGET
       (parse-prop-cond-after-name! ps (prop-name-str ftok)))]
    [(ps-peek-is? ps 'TARGET)
     (ps-consume! ps)
     (and (ps-expect! ps 'IS "Expected 'is' after 'target'.")
          (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)])
            (and (ps-expect! ps 'OWNED "Expected 'owned' after 'target is [not]'.")
                 (list 'cond-target-owned neg?))))]
    [(and (ps-peek-word-ci? ps 0 "count") (ps-peek-is? ps 'OF 1))
     (define ctok (ps-consume! ps))
     (ps-consume! ps) ; OF
     (let ([kwords (ps-parse-name! ps)])
       (and kwords
            (let ([scope
                   (cond
                     [(and (ps-peek-is? ps 'IN 0) (ps-peek-word-ci? ps 1 "inventory"))
                      (ps-consume! ps)
                      (ps-consume! ps)
                      'inventory]
                     [(ps-peek-is? ps 'IN 0)
                      (ps-consume! ps)
                      (let ([rw (ps-parse-ref-name! ps)])
                        (and rw (list 'room rw)))]
                     [else 'world])])
              (and scope
                   (ps-expect! ps 'IS "Expected 'is' in count condition.")
                   (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)])
                     (let-values ([(op rhs ok?) (parse-cmp-rhs! ps)])
                       (and ok?
                            (or (not (eq? op 'eq))
                                (number? rhs)
                                (ps-fail-at ps (ps-peek ps) "Count comparison requires a number."))
                            (let ([node (list 'cond-count-kind ctok kwords scope op rhs)])
                              (if neg? (list 'cond-not node) node)))))))))]
    [(or (and (ps-peek-is? ps 'THE 0) (ps-peek-word-ci? ps 1 "player's"))
         (ps-peek-word-ci? ps 0 "player's"))
     (when (ps-peek-is? ps 'THE) (ps-consume! ps))
     (ps-consume! ps) ; player's
     (let ([ftok (ps-peek ps)])
       (if (not (token-prop-name? ftok))
           (ps-fail-at ps ftok "Expected flag name after \"player's\".")
           (begin
             (ps-consume! ps)
             (and (ps-expect! ps 'IS "Expected 'is' after player's flag.")
                  (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)]
                        [fname (prop-name-str ftok)])
                    (let-values ([(op rhs ok?) (parse-cmp-rhs! ps)])
                      (and ok?
                           (let ([node (if (eq? op 'eq)
                                           (list 'cond-flag-is fname rhs)
                                           (list 'cond-flag-cmp op fname rhs))])
                             (if neg? (list 'cond-not node) node)))))))))]
    [(or (and (ps-peek-is? ps 'THE 0) (ps-peek-is? ps 'PLAYER 1))
         (ps-peek-is? ps 'PLAYER 0))
     (when (ps-peek-is? ps 'THE) (ps-consume! ps))
     (ps-consume! ps) ; PLAYER
     (cond
       [(or (ps-peek-is? ps 'HAS) (ps-peek-word-ci? ps 0 "carries"))
        (ps-consume! ps)
        (let ([tw (ps-parse-ref-name! ps)])
          (and tw (list 'cond-carrying #f tw)))]
       [else
        (and (ps-expect! ps 'IS "Expected 'is', 'has', or 'carries' after 'player' in condition.")
             (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)])
               (cond
                 [(ps-peek-is? ps 'CARRYING)
                  (ps-consume! ps)
                  (let ([tw (ps-parse-ref-name! ps)])
                    (and tw (list 'cond-carrying neg? tw)))]
                 [(ps-peek-is? ps 'IN)
                  (ps-consume! ps)
                  (let ([rw (ps-parse-ref-name! ps)])
                    (and rw (list 'cond-in neg? rw)))]
                 [(ps-peek-is? ps 'WORD)
                  (let ([ftok (ps-consume! ps)])
                    (list 'cond-flag neg? (tok-val ftok)))]
                 [else
                  (ps-fail-at ps (ps-peek ps) "Expected condition after 'player is'.")])))] )]
    [else
     (define after-idx (ps-token-after-ref-name ps 0))
     (cond
       [(and after-idx (ps-peek-is? ps 'IS after-idx))
        (define st-tok (ps-peek ps))
        (define ref-words (ps-parse-ref-name! ps))
        (and ref-words
             (ps-expect! ps 'IS "Expected 'is' in condition.")
             (let ([neg? (if (ps-peek-is? ps 'NOT) (begin (ps-consume! ps) #t) #f)])
               (cond
                 [(ps-peek-is? ps 'IN)
                  (ps-consume! ps)
                  (let ([rw (ps-parse-ref-name! ps)])
                    (and rw (list 'cond-thing-in st-tok neg? ref-words rw)))]
                 [(null? (cdr ref-words))
                  (let-values ([(op rhs ok?) (parse-cmp-rhs! ps)])
                    (and ok?
                         (let ([node (if (eq? op 'eq)
                                         (list 'cond-flag-is (car ref-words) rhs)
                                         (list 'cond-flag-cmp op (car ref-words) rhs))])
                           (if neg? (list 'cond-not node) node))))]
                 [else
                  (ps-fail-at ps (ps-peek ps) "Expected 'in <room>' after reference in condition.")])))]
       [else
        (ps-fail-at ps (ps-peek ps) "Expected condition expression.")])]))

(define (parse-cond-and! ps)
  (define a0 (parse-cond-atom! ps))
  (and a0
       (let loop ([acc (list a0)])
         (if (ps-peek-is? ps 'AND)
             (begin
               (ps-consume! ps)
               (let ([an (parse-cond-atom! ps)])
                 (and an (loop (cons an acc)))))
             (if (null? (cdr acc))
                 (car acc)
                 (cons 'cond-and (reverse acc)))))))

(define (parse-cond-expr! ps)
  (define prev (ps-in-rule-expr? ps))
  (ps-set-in-rule-expr! ps #t)
  (define res
    (let ([c0 (parse-cond-and! ps)])
      (and c0
           (let loop ([acc (list c0)])
             (if (ps-peek-word-ci? ps 0 "or")
                 (begin
                   (ps-consume! ps)
                   (let ([cn (parse-cond-and! ps)])
                     (and cn (loop (cons cn acc)))))
                 (if (null? (cdr acc))
                     (car acc)
                     (cons 'cond-or (reverse acc))))))))
  (ps-set-in-rule-expr! ps prev)
  res)

(define (parse-arith-target! ps)
  (cond
    [(or (and (ps-peek-is? ps 'THE 0) (ps-peek-word-ci? ps 1 "player's"))
         (ps-peek-word-ci? ps 0 "player's"))
     (when (ps-peek-is? ps 'THE) (ps-consume! ps))
     (ps-consume! ps)
     (let ([ftok (ps-peek ps)])
       (if (token-prop-name? ftok)
           (begin (ps-consume! ps) (values 'flag (prop-name-str ftok) #f #t))
           (begin (ps-fail-at ps ftok "Expected flag name after \"player's\".")
                  (values #f #f #f #f))))]
    [(and (ps-peek-is? ps 'TARGET_POS) (token-prop-name? (ps-peek ps 1)))
     (ps-consume! ps)
     (let ([ptok (ps-consume! ps)])
       (values 'prop (prop-name-str ptok) 'target #t))]
    [(and (ps-peek-is? ps 'WORD)
          (split-possessive-word (tok-val (ps-peek ps 0)))
          (token-prop-name? (ps-peek ps 1)))
     (let* ([otok (ps-consume! ps)]
            [owner-str (split-possessive-word (tok-val otok))]
            [ptok (ps-consume! ps)])
       (if (string=? (str-downcase owner-str) "player")
           (values 'flag (prop-name-str ptok) #f #t)
           (values 'prop (prop-name-str ptok) (list owner-str) #t)))]
    [else
     (let ([ftok (ps-peek ps)])
       (if (not (token-prop-name? ftok))
           (begin (ps-fail-at ps ftok "Expected flag or property name.")
                  (values #f #f #f #f))
           (begin
             (ps-consume! ps)
             (if (ps-peek-is? ps 'OF)
                 (begin
                   (ps-consume! ps)
                   (if (ps-peek-is? ps 'TARGET)
                       (begin (ps-consume! ps) (values 'prop (prop-name-str ftok) 'target #t))
                       (let ([rw (ps-parse-ref-name! ps)])
                         (if rw
                             (values 'prop (prop-name-str ftok) rw #t)
                             (values #f #f #f #f)))))
                 (values 'flag (prop-name-str ftok) #f #t)))))]))

(define (parse-single-effect! ps)
  (define t (ps-peek ps))
  (cond
    [(not t) (ps-fail-at ps #f "Expected rule effect.")]
    [(eq? (tok-type t) 'REFUSE)
     (ps-consume! ps)
     (let ([status (if (ps-peek-is? ps 'NUMBER) (tok-val (ps-consume! ps)) 403)])
       (and (ps-expect! ps 'WITH "Expected 'with' in refuse effect.")
            (let ([msg (ps-expect! ps 'STRING "Expected message string after 'with'.")])
              (and msg (list 'eff-refuse status (tok-val msg) t)))))]
    [(eq? (tok-type t) 'SAY)
     (ps-consume! ps)
     (let ([msg (ps-expect! ps 'STRING "Expected quoted message string after 'say'.")])
       (and msg (list 'eff-say (tok-val msg) t)))]
    [(eq? (tok-type t) 'SET)
     (ps-consume! ps)
     (let ([ftok (ps-peek ps)])
       (cond
         [(and (ps-peek-is? ps 'TARGET_POS) (token-prop-name? (ps-peek ps 1)))
          (ps-consume! ps)
          (let ([ptok (ps-consume! ps)])
            (and (ps-expect! ps 'TO "Expected 'to' in 'set target's <prop> to ...'.")
                 (let-values ([(val ok?) (ps-parse-to-param-literal! ps)])
                   (and ok? (list 'eff-set-prop (prop-name-str ptok) val t)))))]
         [(and (ps-peek-is? ps 'WORD)
               (split-possessive-word (tok-val ftok))
               (token-prop-name? (ps-peek ps 1)))
          (ps-consume! ps)
          (let ([owner-str (split-possessive-word (tok-val ftok))]
                [ptok (ps-consume! ps)])
            (and (ps-expect! ps 'TO "Expected 'to' in 'set <owner>'s <prop> to ...'.")
                 (let-values ([(val ok?) (ps-parse-to-param-literal! ps)])
                   (and ok?
                        (if (string=? (str-downcase owner-str) "player")
                            (list 'eff-set (prop-name-str ptok) val t)
                            (list 'eff-set-thing-prop (prop-name-str ptok) (list owner-str) val t))))))]
         [(token-prop-name? ftok)
          (ps-consume! ps)
          (cond
            [(and (ps-peek-is? ps 'OF) (ps-peek-is? ps 'TARGET 1))
             (ps-consume! ps)
             (ps-consume! ps)
             (and (ps-expect! ps 'TO "Expected 'to' in 'set <prop> of target to ...'.")
                  (let-values ([(val ok?) (ps-parse-to-param-literal! ps)])
                    (and ok? (list 'eff-set-prop (prop-name-str ftok) val t))))]
            [(ps-peek-is? ps 'OF)
             (ps-consume! ps)
             (let ([rw (ps-parse-ref-name! ps)])
               (and rw
                    (ps-expect! ps 'TO "Expected 'to' in 'set <prop> of <thing> to ...'.")
                    (let-values ([(val ok?) (ps-parse-to-param-literal! ps)])
                      (and ok? (list 'eff-set-thing-prop (prop-name-str ftok) rw val t)))))]
            [else
             (and (ps-expect! ps 'TO "Expected 'to' in set effect.")
                  (let-values ([(val ok?) (ps-parse-to-param-literal! ps)])
                    (and ok? (list 'eff-set (prop-name-str ftok) val t))))])]
         [else
          (ps-fail-at ps ftok "Expected field or flag name after 'set'.")]))]
    [(eq? (tok-type t) 'RELATE)
     (ps-consume! ps)
     (let ([subj (cond
                   [(ps-peek-is? ps 'TARGET) (ps-consume! ps) 'target]
                   [(ps-in-to-param? ps (ps-peek ps)) (list (tok-val (ps-consume! ps)))]
                   [else (ps-fail-at ps (ps-peek ps) "Expected 'target' after 'relate'.")])])
       (and subj
            (ps-expect! ps 'TO "Expected 'to' after 'relate target'.")
            (let ([other-words (ps-parse-ref-name! ps)])
              (and other-words
                   (ps-expect! ps 'VIA "Expected 'via' in relate effect.")
                   (let ([rel-words (ps-parse-ref-name! ps)])
                     (and rel-words
                          (if (eq? subj 'target)
                              (list 'eff-relate other-words rel-words t)
                              (list 'eff-relate-ref subj other-words rel-words t))))))))]
    [(eq? (tok-type t) 'UNRELATE)
     (ps-consume! ps)
     (let ([subj (cond
                   [(ps-peek-is? ps 'TARGET) (ps-consume! ps) 'target]
                   [(ps-in-to-param? ps (ps-peek ps)) (list (tok-val (ps-consume! ps)))]
                   [else (ps-fail-at ps (ps-peek ps) "Expected 'target' after 'unrelate'.")])])
       (and subj
            (ps-expect! ps 'FROM "Expected 'from' after 'unrelate target'.")
            (let ([other-words (ps-parse-ref-name! ps)])
              (and other-words
                   (ps-expect! ps 'VIA "Expected 'via' in unrelate effect.")
                   (let ([rel-words (ps-parse-ref-name! ps)])
                     (and rel-words
                          (if (eq? subj 'target)
                              (list 'eff-unrelate other-words rel-words t)
                              (list 'eff-unrelate-ref subj other-words rel-words t))))))))]
    [(eq? (tok-type t) 'RECORD)
     (ps-consume! ps)
     (and (ps-expect! ps 'REVISION "Expected 'revision' after 'record'.")
          (list 'eff-record-revision t))]
    [(eq? (tok-type t) 'CREATE)
     (ps-consume! ps)
     (and (ps-consume-indef! ps)
          (let ([kw (ps-parse-name! ps)])
            (and kw
                 (let ([rw (if (ps-peek-is? ps 'ON)
                               (begin (ps-consume! ps) (ps-parse-name! ps))
                               'none)])
                   (and rw (list 'eff-create kw (if (eq? rw 'none) #f rw) t))))))]
    [(eq? (tok-type t) 'DELETE)
     (ps-consume! ps)
     (cond
       [(ps-peek-is? ps 'TARGET)
        (ps-consume! ps)
        (list 'eff-delete t)]
       [(ps-in-to-param? ps (ps-peek ps))
        (list 'eff-delete-ref (list (tok-val (ps-consume! ps))) t)]
       [else
        (ps-fail-at ps (ps-peek ps) "Expected 'target' after 'delete'.")])]
    [(ps-peek-word-ci? ps 0 "teleport")
     (ps-consume! ps)
     (and (ps-expect! ps 'TO "Expected 'to' after 'teleport'.")
          (if (ps-peek-word-ci? ps 0 "world")
              (ps-consume! ps)
              (ps-fail-at ps (ps-peek ps) "Expected 'world' after 'teleport to'."))
          (let ([wtok (ps-expect! ps 'STRING "Expected quoted world ID after 'teleport to world'.")])
            (and wtok
                 (let ([wid (str-trim (tok-val wtok))])
                   (and (or (not (string=? wid ""))
                            (ps-fail-at ps wtok "Teleport target world ID cannot be empty."))
                        (if (ps-peek-is? ps 'AT)
                            (begin
                              (ps-consume! ps)
                              (let ([rtok (ps-expect! ps 'STRING "Expected quoted room route after 'at'.")])
                                (and rtok
                                     (let ([route (str-trim (tok-val rtok))])
                                       (and (or (not (string=? route ""))
                                                (ps-fail-at ps rtok "Teleport target room route cannot be empty."))
                                            (list 'eff-teleport wid route t))))))
                            (list 'eff-teleport wid "" t)))))))]
    [(ps-peek-word-ci? ps 0 "open")
     (ps-consume! ps)
     (and (if (ps-peek-word-ci? ps 0 "screen")
              (ps-consume! ps)
              (ps-fail-at ps (ps-peek ps) "Expected 'screen' after 'open'."))
          (let ([ttok (ps-expect! ps 'STRING "Expected quoted screen tab name (form, datasheet, spec, template, shell, modern, vintage, vault, publish, self-host, admin, media) after 'open screen'.")])
            (and ttok
                 (let ([tab (str-downcase (str-trim (tok-val ttok)))])
                   (and (or (member tab '("form" "datasheet" "spec" "template" "shell" "modern" "vintage" "vault" "publish" "self-host" "admin" "media"))
                            (ps-fail-at ps ttok "open screen tab must be one of: form, datasheet, spec, template, shell, modern, vintage, vault, publish, self-host, admin, media."))
                        (let* ([mode-str
                                (if (and (ps-peek-is? ps 'WITH) (ps-peek-word-ci? ps 1 "mode"))
                                    (begin
                                      (ps-consume! ps)
                                      (ps-consume! ps)
                                      (let ([mtok (ps-expect! ps 'STRING "Expected quoted mode string after 'with mode'.")])
                                        (and mtok (str-downcase (str-trim (tok-val mtok))))))
                                    "")]
                               [ok-mode? (string? mode-str)]
                               [kind-words
                                (and ok-mode?
                                     (if (ps-peek-word-ci? ps 0 "for")
                                         (begin
                                           (ps-consume! ps)
                                           (when (or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN))
                                             (ps-consume! ps))
                                           (ps-parse-name! ps))
                                         'none))])
                          (and ok-mode? kind-words
                               (list 'eff-open-screen tab mode-str (if (eq? kind-words 'none) #f kind-words) t))))))))]
    [(or (ps-peek-word-ci? ps 0 "increase") (ps-peek-word-ci? ps 0 "decrease"))
     (define inc? (ps-peek-word-ci? ps 0 "increase"))
     (ps-consume! ps)
     (let-values ([(kind-tag fname target-ref ok?) (parse-arith-target! ps)])
       (and ok?
            (ps-expect! ps 'BY (string-append "Expected 'by' in '" (if inc? "increase" "decrease") "' effect."))
            (let ([delta (parse-num-operand! ps)])
              (and delta
                   (let ([bound
                          (cond
                            [(and inc? (ps-peek-word-ci? ps 0 "up") (ps-peek-is? ps 'TO 1))
                             (ps-consume! ps)
                             (ps-consume! ps)
                             (parse-num-operand! ps)]
                            [(and (not inc?) (ps-peek-word-ci? ps 0 "down") (ps-peek-is? ps 'TO 1))
                             (ps-consume! ps)
                             (ps-consume! ps)
                             (parse-num-operand! ps)]
                            [else 'none])])
                     (and bound
                          (let ([final-bound (if (eq? bound 'none) #f bound)])
                            (if (eq? kind-tag 'flag)
                                (list (if inc? 'eff-inc-flag 'eff-dec-flag) fname delta final-bound t)
                                (list (if inc? 'eff-inc-prop 'eff-dec-prop) target-ref fname delta final-bound t)))))))))]
    [(ps-peek-word-ci? ps 0 "clamp")
     (ps-consume! ps)
     (let-values ([(kind-tag fname target-ref ok?)
                   (let ([prev-clamp (ps-in-clamp-target? ps)])
                     (ps-set-in-clamp-target! ps #t)
                     (let-values ([(kt fn tr ok) (parse-arith-target! ps)])
                       (ps-set-in-clamp-target! ps prev-clamp)
                       (values kt fn tr ok)))])
       (and ok?
            (if (ps-peek-word-ci? ps 0 "between")
                (ps-consume! ps)
                (ps-fail-at ps (ps-peek ps) "Expected 'between' in 'clamp' effect."))
            (let ([lo (parse-num-operand! ps)])
              (and lo
                   (ps-expect! ps 'AND "Expected 'and' in 'clamp ... between <min> and <max>'.")
                   (let ([hi (parse-num-operand! ps)])
                     (and hi
                          (if (eq? kind-tag 'flag)
                              (list 'eff-clamp-flag fname lo hi t)
                              (list 'eff-clamp-prop target-ref fname lo hi t))))))))]
    [(ps-peek-word-ci? ps 0 "roll")
     (ps-consume! ps)
     (let ([ftok (ps-peek ps)])
       (if (not (token-prop-name? ftok))
           (ps-fail-at ps ftok "Expected flag name after 'roll'.")
           (begin
             (ps-consume! ps)
             (and (ps-expect! ps 'FROM "Expected 'from' in 'roll <flag> from <min> to <max>'.")
                  (let ([min-tok (ps-expect! ps 'NUMBER "Expected minimum integer after 'from'.")])
                    (and min-tok
                         (ps-expect! ps 'TO "Expected 'to' in 'roll <flag> from <min> to <max>'.")
                         (let ([max-tok (ps-expect! ps 'NUMBER "Expected maximum integer after 'to'.")])
                           (and max-tok
                                (let ([min-v (tok-val min-tok)]
                                      [max-v (tok-val max-tok)])
                                  (and (or (and (integer? min-v) (integer? max-v))
                                           (ps-fail-at ps min-tok "'roll' bounds must be integers."))
                                       (or (<= min-v max-v)
                                           (ps-fail-at ps max-tok "'roll' minimum bound cannot exceed maximum."))
                                       (list 'eff-roll (prop-name-str ftok)
                                             (inexact->exact min-v)
                                             (inexact->exact max-v)
                                             t)))))))))))]
    [(ps-peek-word-ci? ps 0 "move")
     (ps-consume! ps)
     (cond
       [(or (ps-peek-is? ps 'PLAYER) (and (ps-peek-is? ps 'THE) (ps-peek-is? ps 'PLAYER 1)))
        (when (ps-peek-is? ps 'THE) (ps-consume! ps))
        (ps-consume! ps)
        (and (ps-expect! ps 'TO "Expected 'to' after 'move player'.")
             (let ([rw (ps-parse-ref-name! ps)])
               (and rw (list 'eff-move-player rw t))))]
       [else
        (let ([subj (if (ps-peek-is? ps 'TARGET)
                        (begin (ps-consume! ps) 'target)
                        (ps-parse-ref-name! ps))])
          (and subj
               (ps-expect! ps 'TO "Expected 'to' in 'move' effect.")
               (cond
                 [(or (ps-peek-is? ps 'PLAYER) (and (ps-peek-is? ps 'THE) (ps-peek-is? ps 'PLAYER 1)))
                  (when (ps-peek-is? ps 'THE) (ps-consume! ps))
                  (ps-consume! ps)
                  (list 'eff-move-thing subj 'inventory #f t)]
                 [(or (ps-peek-word-ci? ps 0 "inventory") (and (ps-peek-is? ps 'THE) (ps-peek-word-ci? ps 1 "inventory")))
                  (when (ps-peek-is? ps 'THE) (ps-consume! ps))
                  (ps-consume! ps)
                  (list 'eff-move-thing subj 'inventory #f t)]
                 [else
                  (let ([rw (ps-parse-ref-name! ps)])
                    (and rw (list 'eff-move-thing subj 'room rw t)))])))])]
    [(or (ps-peek-word-ci? ps 0 "remove") (ps-peek-word-ci? ps 0 "consume"))
     (ps-consume! ps)
     (let ([subj (if (ps-peek-is? ps 'TARGET)
                     (begin (ps-consume! ps) 'target)
                     (ps-parse-ref-name! ps))])
       (and subj (list 'eff-move-thing subj 'nowhere #f t)))]
    [(ps-peek-word-ci? ps 0 "if")
     (ps-consume! ps)
     (let ([cond-node (parse-cond-expr! ps)])
       (and cond-node
            (if (ps-peek-word-ci? ps 0 "then")
                (ps-consume! ps)
                (ps-fail-at ps (ps-peek ps) "Expected 'then' in 'if <cond> then <effect>'."))
            (let ([then-eff (parse-single-effect! ps)])
              (and then-eff
                   (if (or (ps-peek-word-ci? ps 0 "otherwise") (ps-peek-word-ci? ps 0 "else"))
                       (begin
                         (ps-consume! ps)
                         (let ([else-eff (parse-single-effect! ps)])
                           (and else-eff (list 'eff-if cond-node then-eff else-eff t))))
                       (list 'eff-if cond-node then-eff #f t))))))]
    [(or (eq? (tok-type t) 'WORD)
         (and (to-name-token? t) (> (ps-longest-known-phrase-len ps) 0)))
     (define k-prefix (ps-longest-known-phrase-len ps))
     (define init-acc
       (if (> k-prefix 0)
           (let loop-p ([n k-prefix] [pacc '()])
             (if (<= n 0)
                 pacc
                 (loop-p (- n 1) (cons (ps-consume! ps) pacc))))
           (list (ps-consume! ps))))
     (let loop-call ([acc init-acc] [paren-depth 0])
       (define nxt (ps-peek ps))
       (cond
         [(or (not nxt)
              (eq? (tok-type nxt) 'DOT)
              (and (= paren-depth 0)
                   (or (eq? (tok-type nxt) 'AND)
                       (and (eq? (tok-type nxt) 'WORD)
                            (let ([lw (str-downcase (tok-val nxt))])
                              (or (string=? lw "otherwise")
                                  (string=? lw "else")))))))
          (list 'eff-call-raw t (reverse acc))]
         [else
          (define nt (tok-type nxt))
          (define next-depth
            (cond
              [(eq? nt 'LPAREN) (+ paren-depth 1)]
              [(and (eq? nt 'RPAREN) (> paren-depth 0)) (- paren-depth 1)]
              [else paren-depth]))
          (loop-call (cons (ps-consume! ps) acc) next-depth)]))]
    [else
     (ps-fail-at ps t "Expected rule effect (refuse, say, set, relate, unrelate, record revision, create, delete, teleport, increase, decrease, clamp, roll, move, remove, if).")]))

(define (parse-effect-list! ps)
  (define prev (ps-in-rule-expr? ps))
  (ps-set-in-rule-expr! ps #t)
  (define res
    (let ([e0 (parse-single-effect! ps)])
      (and e0
           (let loop ([acc (list e0)])
             (cond
               [(ps-peek-is? ps 'AND)
                (ps-consume! ps)
                (let ([en (parse-single-effect! ps)])
                  (and en (loop (cons en acc))))]
               [(ps-expect! ps 'DOT "Expected '.' at end of rule.")
                (reverse acc)]
               [else #f])))))
  (ps-set-in-rule-expr! ps prev)
  res)

(define (peek-rule-prep? ps)
  (or (ps-peek-is? ps 'ON)
      (ps-peek-is? ps 'TO)
      (ps-peek-is? ps 'WITH)
      (ps-peek-is? ps 'AT)
      (ps-peek-is? ps 'FROM)
      (ps-peek-is? ps 'IN)
      (ps-peek-word-ci? ps 0 "about")))

(define (parse-rule-target-spec! ps)
  (cond
    [(or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN))
     (ps-consume! ps)
     (let ([kn (ps-parse-name! ps)])
       (and kn (list 'indef-name kn)))]
    [else
     (let ([rn (ps-parse-ref-name! ps)])
       (and rn (list 'ref-name rn)))]))

(define (parse-rule-stmt! ps)
  (define ptok (ps-consume! ps))
  (define ptype (tok-type ptok))
  (define base-phase
    (let ([lw (if (eq? ptype 'WORD) (str-downcase (tok-val ptok)) "")])
      (cond
        [(or (eq? ptype 'BEFORE) (string=? lw "before")) 'before]
        [(or (eq? ptype 'AFTER) (string=? lw "after")) 'after]
        [(or (eq? ptype 'CHECK) (string=? lw "check")) 'check]
        [(or (eq? ptype 'INSTEAD) (string=? lw "instead"))
         (when (or (ps-peek-is? ps 'OF) (ps-peek-word-ci? ps 0 "of")) (ps-consume! ps))
         'instead]
        [(or (eq? ptype 'CARRY) (string=? lw "carry"))
         (if (or (ps-peek-is? ps 'OUT) (ps-peek-word-ci? ps 0 "out"))
             (begin (ps-consume! ps) 'carry-out)
             (ps-fail-at ps (ps-peek ps) "Expected 'out' after 'Carry'."))]
        [(or (eq? ptype 'REPORT) (string=? lw "report")) 'report]
        [else #f])))
  (and base-phase
       (let ([vtok (ps-expect! ps 'WORD "Expected action verb after rule phase.")])
         (and vtok
              (let* ([verb-raw (tok-val vtok)]
                     [verb-norm (normalize-verb-gerund verb-raw)]
                     [phase
                      (cond
                        [(and (eq? base-phase 'before) (eq? verb-norm 'render)) 'before-render]
                        [(and (eq? base-phase 'after) (eq? verb-norm 'save)) 'after-save]
                        [(eq? base-phase 'after)
                         (ps-fail-at ps vtok "After rules only support 'After saving ...'.")]
                        [else base-phase])])
                (and phase
                     (let ()
                       (define action-target
                         (let ([prev-t (ps-in-rule-target? ps)])
                           (ps-set-in-rule-target! ps #t)
                           (define res
                             (cond
                               [(or (ps-peek-is? ps 'WHEN) (ps-peek-is? ps 'COLON)) 'any]
                               [(ps-peek-is? ps 'CARDINAL) (list 'cardinal (tok-val (ps-consume! ps)))]
                               [(ps-peek-is? ps 'TO)
                                (ps-consume! ps)
                                (parse-rule-target-spec! ps)]
                               [else
                                (parse-rule-target-spec! ps)]))
                           (ps-set-in-rule-target! ps prev-t)
                           res))
                       (define indirect-target
                         (cond
                           [(not action-target) 'err]
                           [(and (not (eq? action-target 'any)) (peek-rule-prep? ps))
                            (ps-consume! ps)
                            (or (parse-rule-target-spec! ps) 'err)]
                           [else #f]))
                       (and action-target
                            (not (eq? indirect-target 'err))
                            (let ([cond-atoms
                                   (if (ps-peek-is? ps 'WHEN)
                                       (begin
                                         (ps-consume! ps)
                                         (let ([ce (parse-cond-expr! ps)])
                                           (and ce (list ce))))
                                       '())])
                              (and cond-atoms
                                   (ps-expect! ps 'COLON "Expected ':' before rule effects.")
                                   (let ([effects (parse-effect-list! ps)])
                                     (and effects
                                          (list 'rule-stmt ptok phase verb-raw action-target cond-atoms effects indirect-target)))))))))))))

(define (parse-every-turn-stmt! ps)
  (define ptok (ps-consume! ps)) ; Every
  (ps-consume! ps)               ; turn
  (define cond-atoms
    (if (ps-peek-is? ps 'WHEN)
        (begin
          (ps-consume! ps)
          (let ([ce (parse-cond-expr! ps)])
            (and ce (list ce))))
        '()))
  (and cond-atoms
       (ps-expect! ps 'COLON "Expected ':' after Every turn condition.")
       (let ([effects (parse-effect-list! ps)])
         (and effects
              (list 'rule-stmt ptok 'every-turn '* 'any cond-atoms effects #f)))))

(define (parse-understand-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Understand
  (define ptok (ps-expect! ps 'STRING "Expected quoted phrase pattern after 'Understand'."))
  (and ptok
       (let ([pat (str-trim (tok-val ptok))])
         (and (or (not (string=? pat ""))
                  (ps-fail-at ps ptok "Understand phrase pattern cannot be empty."))
              (if (ps-peek-word-ci? ps 0 "as")
                  (ps-consume! ps)
                  (ps-fail-at ps (ps-peek ps) "Expected 'as' after Understand phrase pattern."))
              (cond
                [(and (ps-peek-is? ps 'WORD) (understand-known-verb? (tok-val (ps-peek ps))))
                 (define vtok (ps-consume! ps))
                 (define vraw (tok-val vtok))
                 (define direct-raw
                   (let ([prev-t (ps-in-rule-target? ps)])
                     (ps-set-in-rule-target! ps #t)
                     (define res
                       (cond
                         [(ps-peek-is? ps 'DOT) 'none]
                         [(ps-peek-is? ps 'CARDINAL) (list 'cardinal (tok-val (ps-consume! ps)))]
                         [(ps-peek-is? ps 'TO)
                          (ps-consume! ps)
                          (parse-rule-target-spec! ps)]
                         [else
                          (parse-rule-target-spec! ps)]))
                     (ps-set-in-rule-target! ps prev-t)
                     res))
                 (define indirect-raw
                   (cond
                     [(not direct-raw) 'err]
                     [(and (not (eq? direct-raw 'none)) (peek-rule-prep? ps))
                      (ps-consume! ps)
                      (or (parse-rule-target-spec! ps) 'err)]
                     [else #f]))
                 (and direct-raw
                      (not (eq? indirect-raw 'err))
                      (ps-expect! ps 'DOT "Expected '.' after Understand rule.")
                      (list 'understand-stmt st-tok pat vraw
                            (if (eq? direct-raw 'none) #f direct-raw)
                            indirect-raw))]
                [else
                 (define rn (ps-parse-ref-name! ps))
                 (and rn
                      (ps-expect! ps 'DOT "Expected '.' after Understand rule.")
                      (list 'understand-stmt st-tok pat #f (list 'ref-name rn) #f))])))))

(define (allow-role-symbol rtok)
  (and rtok
       (eq? (tok-type rtok) 'WORD)
       (let ([lw (str-downcase (tok-val rtok))])
         (cond
           [(member lw '("anyone" "everyone" "public" "guest" "guests" "anonymous")) 'anyone]
           [(member lw '("users" "user" "authenticated" "member" "members")) 'users]
           [(member lw '("owners" "owner" "author" "authors" "creator" "creators")) 'owners]
           [(member lw '("editors" "editor")) 'editors]
           [(member lw '("admins" "admin" "administrator" "administrators")) 'admins]
           [(member lw '("super-admins" "super-admin" "super_admins" "super_admin" "superadmins" "superadmin")) 'super-admins]
           [else #f]))))

(define (parse-allow-role! ps)
  (define rtok (ps-peek ps))
  (cond
    [(and (ps-peek-word-ci? ps 0 "super")
          (or (ps-peek-word-ci? ps 1 "admin") (ps-peek-word-ci? ps 1 "admins")))
     (ps-consume! ps)
     (ps-consume! ps)
     'super-admins]
    [(allow-role-symbol rtok)
     => (lambda (sym) (ps-consume! ps) sym)]
    [else
     (ps-fail-at ps rtok
                 (if rtok
                     (string-append "Unknown role '" (tok-val->str rtok) "' in Allow policy.")
                     "Expected role in Allow policy."))]))

(define (allow-verb-symbols vtok)
  (and vtok
       (memq (tok-type vtok) '(WORD CREATE DELETE))
       (let ([lw (str-downcase (tok-val vtok))])
         (cond
           [(or (string=? lw "read") (string=? lw "reading")) '(look examine search)]
           [(or (string=? lw "write") (string=? lw "writing")) '(create update)]
           [(or (string=? lw "manage") (string=? lw "managing")) '(create update delete)]
           [(or (string=? lw "look") (string=? lw "looking")
                (string=? lw "list") (string=? lw "listing")) '(look)]
           [(or (string=? lw "examine") (string=? lw "examining")
                (string=? lw "view") (string=? lw "viewing")
                (string=? lw "inspect") (string=? lw "inspecting")) '(examine)]
           [(or (string=? lw "search") (string=? lw "searching")) '(search)]
           [(or (string=? lw "create") (string=? lw "creating")) '(create)]
           [(or (string=? lw "update") (string=? lw "updating")
                (string=? lw "edit") (string=? lw "editing")) '(update)]
           [(or (string=? lw "delete") (string=? lw "deleting")
                (string=? lw "remove") (string=? lw "removing")) '(delete)]
           [(or (string=? lw "go") (string=? lw "going")
                (string=? lw "enter") (string=? lw "entering")
                (string=? lw "visit") (string=? lw "visiting")
                (string=? lw "travel") (string=? lw "traveling") (string=? lw "travelling")) '(go)]
           [(or (string=? lw "use") (string=? lw "using")) '(use)]
           [(or (string=? lw "take") (string=? lw "taking")) '(take)]
           [(or (string=? lw "drop") (string=? lw "dropping")) '(drop)]
           [(or (string=? lw "talk") (string=? lw "talking")) '(talk)]
           [(or (string=? lw "order") (string=? lw "ordering")) '(order)]
           [(or (string=? lw "publish") (string=? lw "publishing")) '(publish)]
           [(or (string=? lw "unpublish") (string=? lw "unpublishing")) '(unpublish)]
           [(or (string=? lw "archive") (string=? lw "archiving")) '(archive)]
           [else #f]))))

(define (parse-allow-target! ps)
  (when (or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN) (ps-peek-is? ps 'THE))
    (ps-consume! ps))
  (cond
    [(or (ps-peek-word-ci? ps 0 "everything")
         (ps-peek-word-ci? ps 0 "all")
         (ps-peek-word-ci? ps 0 "anything"))
     (ps-consume! ps)
     'any-target]
    [else
     (define ttok (ps-peek ps))
     (define ws (ps-parse-name! ps))
     (and ws (cons ttok ws))]))

(define (parse-allow-scope! ps)
  (cond
    [(ps-peek-is? ps 'IN)
     (define stok (ps-consume! ps))
     (define rwords (ps-parse-ref-name! ps))
     (and rwords (list 'room-scope stok rwords))]
    [(ps-peek-is? ps 'ON)
     (define stok (ps-consume! ps))
     (define gtok (ps-expect! ps 'STRING "Expected quoted route glob pattern after 'on' in Allow policy."))
     (and gtok
          (let ([pat (str-trim (tok-val gtok))])
            (if (or (string=? pat "")
                    (not (str-prefix? pat "/"))
                    (str-contains? pat "..")
                    (str-contains? pat "\\"))
                (ps-fail-at ps gtok "Route scope pattern in Allow policy must start with '/' and must not contain '..' or '\\'.")
                (list 'route-scope stok pat))))]
    [else #f]))

(define (parse-allow-stmt! ps)
  (define st-tok (ps-consume! ps)) ; Allow
  (define r0 (parse-allow-role! ps))
  (and r0
       (let loop-roles ([racc (list r0)])
         (cond
           [(ps-peek-is? ps 'COMMA)
            (ps-consume! ps)
            (when (ps-peek-is? ps 'AND) (ps-consume! ps))
            (define rn (parse-allow-role! ps))
            (and rn (loop-roles (cons rn racc)))]
           [(ps-peek-is? ps 'AND)
            (ps-consume! ps)
            (define rn (parse-allow-role! ps))
            (and rn (loop-roles (cons rn racc)))]
           [(ps-expect! ps 'TO "Expected 'to' after role list in Allow policy.")
            (define vtok0 (ps-peek ps))
            (define vs0 (allow-verb-symbols vtok0))
            (if (not vs0)
                (ps-fail-at ps vtok0
                            (if vtok0
                                (string-append "Unknown verb '" (tok-val->str vtok0) "' in Allow policy.")
                                "Expected verb after 'to' in Allow policy."))
                (begin
                  (ps-consume! ps)
                  (let loop-verbs ([vacc vs0])
                    (cond
                      [(ps-peek-is? ps 'COMMA)
                       (ps-consume! ps)
                       (when (ps-peek-is? ps 'AND) (ps-consume! ps))
                       (let* ([vt (ps-peek ps)]
                              [vs (allow-verb-symbols vt)])
                         (if (not vs)
                             (ps-fail-at ps vt
                                         (if vt
                                             (string-append "Unknown verb '" (tok-val->str vt) "' in Allow policy.")
                                             "Expected verb in Allow policy."))
                             (begin
                               (ps-consume! ps)
                               (loop-verbs (append vacc vs)))))]
                      [(and (ps-peek-is? ps 'AND) (allow-verb-symbols (ps-peek ps 1)))
                       (ps-consume! ps)
                       (let* ([vt (ps-peek ps)]
                              [vs (allow-verb-symbols vt)])
                         (ps-consume! ps)
                         (loop-verbs (append vacc vs)))]
                      [else
                       (when (and (memq 'go vacc) (ps-peek-is? ps 'TO))
                         (ps-consume! ps))
                       (define (finish-allow! targets)
                         (define scope-node
                           (if (or (ps-peek-is? ps 'IN) (ps-peek-is? ps 'ON))
                               (parse-allow-scope! ps)
                               'none))
                         (and scope-node
                              (ps-expect! ps 'DOT "Expected '.' after Allow policy.")
                              (list 'allow-stmt
                                    st-tok
                                    (reverse racc)
                                    vacc
                                    targets
                                    (if (eq? scope-node 'none) #f scope-node))))
                       (cond
                         [(or (ps-peek-is? ps 'IN) (ps-peek-is? ps 'ON))
                          (finish-allow! (list 'any-target))]
                         [else
                          (define t0 (parse-allow-target! ps))
                          (and t0
                               (let loop-targets ([tacc (list t0)])
                                 (cond
                                   [(ps-peek-is? ps 'COMMA)
                                    (ps-consume! ps)
                                    (when (ps-peek-is? ps 'AND) (ps-consume! ps))
                                    (define tn (parse-allow-target! ps))
                                    (and tn (loop-targets (cons tn tacc)))]
                                   [(ps-peek-is? ps 'AND)
                                    (ps-consume! ps)
                                    (define tn (parse-allow-target! ps))
                                    (and tn (loop-targets (cons tn tacc)))]
                                   [else
                                    (finish-allow! (reverse tacc))])))])]))))]
           [else #f]))))

(define (parse-to-decl! ps)
  (define st-tok (ps-consume! ps)) ; To / to
  (define name-words
    (let loop-nm ([acc '()])
      (define t (ps-peek ps))
      (if (to-name-token? t)
          (loop-nm (cons (prop-name-str (ps-consume! ps)) acc))
          (reverse acc))))
  (if (null? name-words)
      (ps-fail-at ps (ps-peek ps) "Expected phrase name after 'To'.")
      (let ([params
             (if (ps-peek-is? ps 'LPAREN)
                 (begin
                   (ps-consume! ps)
                   (if (ps-peek-is? ps 'RPAREN)
                       (begin (ps-consume! ps) '())
                       (let loop-p ([acc '()])
                         (define ptok (ps-peek ps))
                         (if (not (to-param-token? ptok))
                             (ps-fail-at ps ptok "Expected parameter name in 'To' phrase.")
                             (begin
                               (ps-consume! ps)
                               (let* ([pstr (prop-name-str ptok)]
                                      [psym (normalize-id pstr)])
                                 (if (memq psym acc)
                                     (ps-fail-at ps ptok
                                                 (string-append "Duplicate parameter '" pstr "' in 'To' phrase."))
                                     (let ([next-acc (cons psym acc)])
                                       (cond
                                         [(ps-peek-is? ps 'COMMA)
                                          (ps-consume! ps)
                                          (loop-p next-acc)]
                                         [(ps-expect! ps 'RPAREN "Expected ')' after 'To' phrase parameters.")
                                          (reverse next-acc)]
                                         [else #f])))))))))
                 '())])
        (and params
             (ps-expect! ps 'COLON "Expected ':' before 'To' phrase effects.")
             (let ([prev-in-to (ps-in-to-body? ps)]
                   [prev-params (ps-to-param-syms ps)])
               (ps-set-in-to-body! ps #t)
               (ps-set-to-param-syms! ps params)
               (define body-effects (parse-effect-list! ps))
               (ps-set-in-to-body! ps prev-in-to)
               (ps-set-to-param-syms! ps prev-params)
               (and body-effects
                    (list 'to-decl st-tok name-words params body-effects)))))))

;; ---------------------------------------------------------------------------
;; Top-Level Recursive-Descent Statement Dispatcher
;; ---------------------------------------------------------------------------

(define (parse-next-stmt! ps)
  (define t0 (ps-peek ps))
  (cond
    [(not t0) #f]
    [(or (eq? (tok-type t0) 'TITLE)
         (and (ps-peek-word-ci? ps 0 "title")
              (ps-peek-is? ps 'IS 1)
              (not (ps-peek-is? ps 'A 2))
              (not (ps-peek-is? ps 'AN 2))
              (not (ps-peek-is? ps 'CARDINAL 2))))
     (parse-title-stmt! ps)]
    [(or (eq? (tok-type t0) 'INTRO)
         (and (ps-peek-word-ci? ps 0 "intro")
              (ps-peek-is? ps 'IS 1)
              (not (ps-peek-is? ps 'A 2))
              (not (ps-peek-is? ps 'AN 2))
              (not (ps-peek-is? ps 'CARDINAL 2))))
     (parse-intro-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "subtitle")
          (ps-peek-is? ps 'IS 1)
          (not (ps-peek-is? ps 'A 2))
          (not (ps-peek-is? ps 'AN 2))
          (not (ps-peek-is? ps 'CARDINAL 2)))
     (parse-string-stmt! ps 'subtitle-stmt "Subtitle")]
    [(and (ps-peek-word-ci? ps 0 "default") (ps-peek-word-ci? ps 1 "mode"))
     (parse-two-word-string-stmt! ps 'default-mode-stmt "Default mode" '("adventure" "browse"))]
    [(and (ps-peek-word-ci? ps 0 "default") (ps-peek-word-ci? ps 1 "scope"))
     (parse-two-word-string-stmt! ps 'default-scope-stmt "Default scope" '("room" "all"))]
    [(and (ps-peek-word-ci? ps 0 "theme")
          (ps-peek-is? ps 'IS 1)
          (not (ps-peek-is? ps 'A 2))
          (not (ps-peek-is? ps 'AN 2))
          (not (ps-peek-is? ps 'CARDINAL 2)))
     (parse-string-stmt! ps 'theme-stmt "Theme" '("sci" "noir" "parchment" "editorial"))]
    [(and (ps-peek-word-ci? ps 0 "map") (ps-peek-word-ci? ps 1 "title"))
     (parse-two-word-string-stmt! ps 'map-title-stmt "Map title")]
    [(and (ps-peek-word-ci? ps 0 "soundtrack")
          (ps-peek-is? ps 'IS 1)
          (not (ps-peek-is? ps 'A 2))
          (not (ps-peek-is? ps 'AN 2))
          (not (ps-peek-is? ps 'CARDINAL 2)))
     (parse-string-stmt! ps 'soundtrack-stmt "Soundtrack")]
    [(and (ps-peek-word-ci? ps 0 "splash")
          (ps-peek-is? ps 'IS 1)
          (not (ps-peek-is? ps 'A 2))
          (not (ps-peek-is? ps 'AN 2))
          (not (ps-peek-is? ps 'CARDINAL 2))
          (not (and (token-exit-dir? (ps-peek ps 2)) (ps-peek-is? ps 'OF 3))))
     (parse-splash-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "splash")
          (ps-peek-word-ci? ps 1 "mode")
          (ps-peek-is? ps 'IS 2)
          (not (ps-peek-is? ps 'A 3))
          (not (ps-peek-is? ps 'AN 3))
          (not (ps-peek-is? ps 'CARDINAL 3)))
     (parse-splash-mode-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "design")
          (ps-peek-is? ps 'IS 1)
          (not (ps-peek-is? ps 'A 2))
          (not (ps-peek-is? ps 'AN 2))
          (not (ps-peek-is? ps 'CARDINAL 2)))
     (parse-design-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "templates")
          (ps-peek-word-ci? ps 1 "live")
          (ps-peek-is? ps 'IN 2)
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1)))
     (parse-templates-live-in-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "template")
          (ps-peek-word-ci? ps 1 "pack")
          (ps-peek-is? ps 'IS 2)
          (not (ps-peek-is? ps 'A 3))
          (not (ps-peek-is? ps 'AN 3))
          (not (ps-peek-is? ps 'CARDINAL 3)))
     (parse-template-pack-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "template")
          (ps-peek-is? ps 'IS 1)
          (not (ps-peek-is? ps 'A 2))
          (not (ps-peek-is? ps 'AN 2))
          (not (ps-peek-is? ps 'CARDINAL 2)))
     (parse-template-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "layout")
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1))
          (or (ps-peek-is? ps 'STRING 1) (ps-peek-word-ci? ps 1 "uses")))
     (parse-layout-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "slot")
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1))
          (or (ps-peek-is? ps 'STRING 1) (ps-peek-is? ps 'IS 2)))
     (parse-slot-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "deploy") (ps-peek-word-ci? ps 1 "as"))
     (parse-deploy-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "companion") (ps-peek-word-ci? ps 1 "prompt"))
     (parse-two-word-string-stmt! ps 'companion-prompt-stmt "Companion prompt")]
    [(and (ps-peek-word-ci? ps 0 "status") (ps-peek-word-ci? ps 1 "shows"))
     (parse-status-shows! ps)]
    [(and (ps-peek-word-ci? ps 0 "include")
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1)))
     (parse-include-stmt! ps parse-tokens)]
    [(and (ps-peek-word-ci? ps 0 "link")
          (ps-peek-word-ci? ps 1 "exit"))
     (parse-link-exit-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "transclude")
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1)))
     (parse-transclude-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "Understand")
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1)))
     (parse-understand-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "Every")
          (ps-peek-word-ci? ps 1 "turn")
          (or (ps-peek-is? ps 'WHEN 2) (ps-peek-is? ps 'COLON 2)))
     (parse-every-turn-stmt! ps)]
    [(and (ps-peek-word-ci? ps 0 "allow")
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1)))
     (parse-allow-stmt! ps)]
    [(and (or (ps-peek-is? ps 'TO 0) (ps-peek-word-ci? ps 0 "to"))
          (not (ps-peek-is? ps 'IS 1))
          (not (ps-peek-is? ps 'RELATES 1)))
     (parse-to-decl! ps)]
    [(or (memq (tok-type t0) '(BEFORE AFTER CHECK INSTEAD CARRY REPORT))
         (and (eq? (tok-type t0) 'WORD)
              (member (str-downcase (tok-val t0)) '("before" "after" "check" "instead" "report"))
              (not (ps-peek-is? ps 'IS 1))
              (not (ps-peek-is? ps 'RELATES 1)))
         (and (ps-peek-word-ci? ps 0 "carry")
              (or (ps-peek-is? ps 'OUT 1) (ps-peek-word-ci? ps 1 "out"))))
     (parse-rule-stmt! ps)]
    [(memq (tok-type t0) '(A_CAP AN_CAP A AN)) (parse-a-decl! ps)]
    [(or (eq? (tok-type t0) 'CARDINAL)
         (and (token-exit-dir? t0) (ps-peek-is? ps 'OF 1)))
     (parse-room-exit-dir-first! ps)]
    [(and (memq (tok-type t0) '(THE_CAP THE))
          (ps-peek-is? ps 'PLAYER 1)
          (ps-peek-is? ps 'STARTS 2))
     (parse-player-start! ps)]
    [(and (memq (tok-type t0) '(THE_CAP THE))
          (ps-peek-is? ps 'HOTSPOT 1)
          (ps-peek-is? ps 'OF 2))
     (parse-hotspot-stmt! ps)]
    [(and (memq (tok-type t0) '(THE_CAP THE))
          (ps-peek-word-ci? ps 1 "exit")
          (or (ps-peek-is? ps 'CARDINAL 2) (ps-peek-is? ps 'IN 2) (ps-peek-is? ps 'OUT 2) (ps-peek-is? ps 'WORD 2))
          (ps-peek-is? ps 'OF 3))
     (parse-exit-hotspot-stmt! ps)]
    [(and (memq (tok-type t0) '(THE_CAP THE))
          (ps-peek-word-ci? ps 1 "visual")
          (ps-peek-word-ci? ps 2 "prompt")
          (ps-peek-is? ps 'OF 3))
     (parse-prop-assign! ps)]
    [(and (memq (tok-type t0) '(THE_CAP THE))
          (ps-peek-word-ci? ps 1 "splash")
          (ps-peek-word-ci? ps 2 "mode")
          (ps-peek-is? ps 'OF 3))
     (parse-prop-assign! ps)]
    [(and (memq (tok-type t0) '(THE_CAP THE))
          (token-prop-name? (ps-peek ps 1))
          (ps-peek-is? ps 'OF 2))
     (parse-prop-assign! ps)]
    [else
     ;; <Rel> relates ... OR <ref-name> is ...
     (define after-idx (ps-token-after-ref-name ps 0))
     (cond
       [(not after-idx)
        (ps-fail-at ps t0 (string-append "Unexpected start of statement near '" (tok-val->str t0) "'."))]
       [(ps-peek-is? ps 'RELATES after-idx)
        (parse-relation-decl! ps)]
       [(ps-peek-is? ps 'IS after-idx)
        (define st-tok t0)
        (define subj (ps-parse-ref-name! ps))
        (and subj
             (ps-expect! ps 'IS "Expected 'is'.")
             (cond
               [(or (ps-peek-is? ps 'CARDINAL)
                    (and (token-exit-dir? (ps-peek ps)) (ps-peek-is? ps 'OF 1)))
                (parse-room-exit-subj-first ps st-tok subj)]
               [(and (or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN))
                     (or (ps-peek-is? ps 'ROOM 1) (ps-peek-word-ci? ps 1 "section")))
                (parse-room-decl-after-is ps st-tok subj)]
               [(or (ps-peek-is? ps 'A) (ps-peek-is? ps 'AN))
                (parse-thing-decl-after-is ps st-tok subj)]
               [else
                (ps-fail-at ps (ps-peek ps) "Expected 'a <kind>', 'a room', or cardinal direction after 'is'.")]))]
       [else
        (ps-fail-at ps (ps-peek ps after-idx) "Expected 'is' or 'relates' in statement.")])]))

(define (parse-tokens tokens add-err!)
  (define ps (make-pstate tokens add-err!))
  (define acc '())
  (define failed? #f)
  (run-iterative
   (lambda () (and (not failed?) (not (ps-at-eof? ps))))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) (not failed?) (not (ps-at-eof? ps)))
         (define st (parse-next-stmt! ps))
         (if st
             (begin
               (set! acc (cons st acc))
               (inner (+ k 1)))
             (set! failed? #t))))))
  (if failed? #f (safe-reverse acc)))

;; ---------------------------------------------------------------------------
;; To-Phrase Validation, Rule Lowering, Allow Policy Compilation & Understand
;; ---------------------------------------------------------------------------

(define (phrase-prefix-match phrases-hash raw-toks)
  (define n (length raw-toks))
  (define (take-n xs k)
    (let loop ([rest xs] [i k] [acc '()])
      (if (or (<= i 0) (null? rest))
          (reverse acc)
          (loop (cdr rest) (- i 1) (cons (car rest) acc)))))
  (define (drop-n xs k)
    (let loop ([rest xs] [i k])
      (if (or (<= i 0) (null? rest))
          rest
          (loop (cdr rest) (- i 1)))))
  (define (phrase-tok-ok? t)
    (memq (tok-type t)
          '(WORD AND A AN THE TO IS NOT IN OUT ON AT FROM WITH BY OF CREATE DELETE)))
  (let loop-len ([l n])
    (cond
      [(<= l 0) (values #f #f #f)]
      [else
       (define p-toks (take-n raw-toks l))
       (if (andmap phrase-tok-ok? p-toks)
           (let ([psym (words->id (map (lambda (t)
                                         (define v (tok-val t))
                                         (if (symbol? v) (symbol->string v) v))
                                       p-toks))])
             (if (hash-has-key? phrases-hash psym)
                 (values psym (hash-ref phrases-hash psym) (drop-n raw-toks l))
                 (loop-len (- l 1))))
           (loop-len (- l 1)))])))

(define (tok-last xs)
  (if (null? (cdr xs)) (car xs) (tok-last (cdr xs))))

(define (tok-drop-last xs)
  (if (null? (cdr xs)) '() (cons (car xs) (tok-drop-last (cdr xs)))))

(define (parse-call-args rem-toks call-tok fail-tok)
  (define trimmed-toks
    (if (and (pair? rem-toks)
             (eq? (tok-type (car rem-toks)) 'LPAREN)
             (pair? (cdr rem-toks))
             (eq? (tok-type (tok-last rem-toks)) 'RPAREN))
        (tok-drop-last (cdr rem-toks))
        rem-toks))
  (cond
    [(null? trimmed-toks) (values '() #t)]
    [else
     (define segments-rev '())
     (define cur-rev '())
     (define comma-err? #f)
     (for-each
      (lambda (tk)
        (cond
          [(eq? (tok-type tk) 'COMMA)
           (if (null? cur-rev)
               (set! comma-err? #t)
               (begin
                 (set! segments-rev (cons (reverse cur-rev) segments-rev))
                 (set! cur-rev '())))]
          [else
           (set! cur-rev (cons tk cur-rev))]))
      trimmed-toks)
     (cond
       [(or comma-err? (null? cur-rev))
        (fail-tok call-tok "Invalid empty argument in phrase call.")
        (values '() #f)]
       [else
        (define segs (reverse (cons (reverse cur-rev) segments-rev)))
        (define args-rev '())
        (define arg-ok? #t)
        (for-each
         (lambda (seg)
           (when arg-ok?
             (cond
               [(and (= (length seg) 1) (eq? (tok-type (car seg)) 'TARGET))
                (set! args-rev (cons 'target args-rev))]
               [(and (= (length seg) 1) (memq (tok-type (car seg)) '(STRING NUMBER BOOL)))
                (set! args-rev (cons (list 'arg-lit (tok-val (car seg))) args-rev))]
               [else
                (define seg2
                  (if (and (pair? (cdr seg))
                           (memq (tok-type (car seg)) '(THE A AN)))
                      (cdr seg)
                      seg))
                (if (andmap (lambda (t)
                              (not (memq (tok-type t)
                                         '(STRING NUMBER BOOL DOT COMMA COLON LPAREN RPAREN TARGET TARGET_POS))))
                            seg2)
                    (set! args-rev (cons (list 'arg-words
                                               (map (lambda (t)
                                                      (define v (tok-val t))
                                                      (if (symbol? v) (symbol->string v) v))
                                                    seg2))
                                         args-rev))
                    (begin
                      (fail-tok (car seg) "Invalid argument in phrase call.")
                      (set! arg-ok? #f)))])))
         segs)
        (if arg-ok?
            (values (reverse args-rev) #t)
            (values '() #f))])]))

(define (build-and-validate-phrases! include-to-decls-raw user-to-decls-raw fail-tok)
  (define phrases-hash (hasheq))
  (define ok? #t)
  (for-each
   (lambda (td)
     (define key (words->id (list-ref td 2)))
     (set! phrases-hash (hash-set phrases-hash key td)))
   include-to-decls-raw)
  (define user-seen (hasheq))
  (for-each
   (lambda (td)
     (when ok?
       (define st-tok (list-ref td 1))
       (define key (words->id (list-ref td 2)))
       (cond
         [(hash-has-key? user-seen key)
          (fail-tok st-tok
                    (string-append "Duplicate 'To' phrase definition: '"
                                   (words->display (list-ref td 2)) "'."))
          (set! ok? #f)]
         [else
          (set! user-seen (hash-set user-seen key #t))
          (set! phrases-hash (hash-set phrases-hash key td))])))
   user-to-decls-raw)
  (define call-graph (hasheq))
  (define (collect-calls-from-eff e edges-rev)
    (cond
      [(not (pair? e)) edges-rev]
      [(eq? (car e) 'eff-call-raw)
       (define ctok (list-ref e 1))
       (define raw-toks (list-ref e 2))
       (define-values (callee-sym callee-td rem-toks) (phrase-prefix-match phrases-hash raw-toks))
       (cond
         [(not callee-sym)
          (fail-tok ctok (string-append "Unknown rule effect or phrase: '" (tok-val->str ctok) "'."))
          (set! ok? #f)
          edges-rev]
         [else
          (define-values (args args-ok?) (parse-call-args rem-toks ctok fail-tok))
          (cond
            [(not args-ok?)
             (set! ok? #f)
             edges-rev]
            [(not (= (length args) (length (list-ref callee-td 3))))
             (fail-tok ctok
                       (string-append "Phrase '" (words->display (list-ref callee-td 2))
                                      "' expects " (number->string (length (list-ref callee-td 3)))
                                      " argument(s), got " (number->string (length args)) "."))
             (set! ok? #f)
             edges-rev]
            [else
             (cons (cons callee-sym ctok) edges-rev)])])]
      [(eq? (car e) 'eff-if)
       (define e1 (collect-calls-from-eff (list-ref e 2) edges-rev))
       (if (list-ref e 3)
           (collect-calls-from-eff (list-ref e 3) e1)
           e1)]
      [else edges-rev]))
  (when ok?
    (for-each
     (lambda (pair)
       (when ok?
         (define psym (car pair))
         (define td (cdr pair))
         (define edges-rev '())
         (for-each
          (lambda (eff)
            (when ok?
              (set! edges-rev (collect-calls-from-eff eff edges-rev))))
          (list-ref td 4))
         (set! call-graph (hash-set call-graph psym (reverse edges-rev)))))
     (hasheq->alist phrases-hash)))
  (when ok?
    (define visited (hasheq))
    (define (dfs-cycle psym visiting)
      (cond
        [(hash-has-key? visited psym) #t]
        [else
         (define edges (hash-ref call-graph psym '()))
         (define next-visiting (cons psym visiting))
         (define sub-ok? #t)
         (for-each
          (lambda (edge)
            (when sub-ok?
              (define callee (car edge))
              (define ctok (cdr edge))
              (cond
                [(memq callee next-visiting)
                 (fail-tok ctok
                           (string-append "Recursive 'To' phrase call detected for '"
                                          (symbol->string callee) "'."))
                 (set! sub-ok? #f)]
                [(not (dfs-cycle callee next-visiting))
                 (set! sub-ok? #f)])))
          edges)
         (when sub-ok?
           (set! visited (hash-set visited psym #t)))
         sub-ok?]))
    (for-each
     (lambda (pair)
       (when ok?
         (unless (dfs-cycle (car pair) '())
           (set! ok? #f))))
     (hasheq->alist phrases-hash)))
  (values phrases-hash ok?))

(define (lower-num-operand op [env '()])
  (cond
    [(number? op) op]
    [(and (pair? op) (eq? (car op) 'param-ref))
     (define b (assq (cadr op) env))
     (if (and b (pair? (cdr b)) (eq? (cadr b) 'arg-lit))
         (caddr b)
         op)]
    [(and (pair? op) (eq? (car op) 'prop-ref))
     (list 'prop-ref (normalize-id (cadr op)))]
    [(and (pair? op) (eq? (car op) 'thing-prop-ref-raw))
     (define ws (cadr op))
     (define p (normalize-id (caddr op)))
     (define b (and (= (length ws) 1) (assq (normalize-id (car ws)) env)))
     (cond
       [(and b (eq? (cdr b) 'target))
        (list 'prop-ref p)]
       [(and b (pair? (cdr b)) (eq? (cadr b) 'arg-ref))
        (list 'thing-prop-ref (words->id (caddr b)) p)]
       [else
        (list 'thing-prop-ref (words->id ws) p)])]
    [(and (pair? op) (eq? (car op) 'flag-ref))
     (list 'flag-ref (normalize-id (cadr op)))]
    [else op]))

(define (lower-rules-and-policies! compile-spec rules-raw allow-stmts-raw versioned-kinds
                                   kinds-hash rooms-hash things-hash phrases-hash
                                   resolve-kind fail-tok [allow-policies-box #f])
  (define rs rules-raw)
  (define counter 0)
  (define acc '())
  (define ok? #t)

  (define (resolve-param-val v env etok)
    (cond
      [(and (pair? v) (eq? (car v) 'param-ref))
       (define b (assq (cadr v) env))
       (cond
         [(and b (pair? (cdr b)) (eq? (cadr b) 'arg-lit)) (caddr b)]
         [else
          (fail-tok etok "Expected literal value for phrase parameter.")
          #f])]
      [else v]))

  (define (resolve-param-thing-ref ref-words env)
    (cond
      [(eq? ref-words 'target) 'target]
      [(and (list? ref-words) (= (length ref-words) 1)
            (assq (normalize-id (car ref-words)) env))
       => (lambda (b)
            (define arg (cdr b))
            (cond
              [(eq? arg 'target) 'target]
              [(and (pair? arg) (eq? (car arg) 'arg-ref)) (cadr arg)]
              [(and (pair? arg) (eq? (car arg) 'arg-lit)) (list (format "~a" (cadr arg)))]
              [else ref-words]))]
      [else ref-words]))

  (define (subst-template-params tmpl env)
    (if (or (null? env) (not (string? tmpl)))
        tmpl
        (let ([len (string-length tmpl)]
              [i 0]
              [chunks '()])
          (define (strip-of-suffix expr suffix)
            (define elen (string-length expr))
            (define slen (string-length suffix))
            (if (and (> elen slen) (string=? (substring expr (- elen slen)) suffix))
                (str-trim (substring expr 0 (- elen slen)))
                #f))
          (define (strip-pos-prefix expr prefix)
            (define plen (string-length prefix))
            (if (and (> (string-length expr) plen) (str-prefix? expr prefix))
                (str-trim (substring expr plen))
                #f))
          (define (rewrite-slot inner-str)
            (define expr (str-downcase (str-trim inner-str)))
            (let loop-env ([es env])
              (cond
                [(null? es) (string-append "[" inner-str "]")]
                [else
                 (define psym (caar es))
                 (define arg (cdar es))
                 (define pstr (symbol->string psym))
                 (cond
                   [(or (string=? expr pstr)
                        (string=? expr (string-append "name of " pstr)))
                    (cond
                      [(eq? arg 'target) "[name of target]"]
                      [(and (pair? arg) (eq? (car arg) 'arg-lit))
                       (let ([v (cadr arg)])
                         (cond [(eq? v #t) "true"]
                               [(eq? v #f) "false"]
                               [else (format "~a" v)]))]
                      [(and (pair? arg) (eq? (car arg) 'arg-ref))
                       (let* ([tid (words->id (cadr arg))]
                              [vec (hash-ref things-hash tid #f)])
                         (if vec (vector-ref vec 1) (words->display (cadr arg))))]
                      [else (string-append "[" inner-str "]")])]
                   [(string=? expr (string-append "id of " pstr))
                    (cond
                      [(eq? arg 'target) "[id of target]"]
                      [(and (pair? arg) (eq? (car arg) 'arg-ref))
                       (symbol->string (words->id (cadr arg)))]
                      [else (string-append "[" inner-str "]")])]
                   [(string=? expr (string-append "kind of " pstr))
                    (cond
                      [(eq? arg 'target) "[kind of target]"]
                      [(and (pair? arg) (eq? (car arg) 'arg-ref))
                       (let* ([tid (words->id (cadr arg))]
                              [vec (hash-ref things-hash tid #f)])
                         (if vec (symbol->string (vector-ref vec 0)) "thing"))]
                      [else (string-append "[" inner-str "]")])]
                   [(strip-of-suffix expr (string-append " of " pstr))
                    => (lambda (prop-part)
                         (cond
                           [(eq? arg 'target) (string-append "[" prop-part " of target]")]
                           [(and (pair? arg) (eq? (car arg) 'arg-ref))
                            (string-append "[" prop-part " of " (symbol->string (words->id (cadr arg))) "]")]
                           [else (string-append "[" inner-str "]")]))]
                   [(strip-pos-prefix expr (string-append pstr "'s "))
                    => (lambda (prop-part)
                         (cond
                           [(eq? arg 'target) (string-append "[" prop-part " of target]")]
                           [(and (pair? arg) (eq? (car arg) 'arg-ref))
                            (string-append "[" prop-part " of " (symbol->string (words->id (cadr arg))) "]")]
                           [else (string-append "[" inner-str "]")]))]
                   [else (loop-env (cdr es))])])))
          (run-iterative
           (lambda () (< i len))
           (lambda ()
             (let inner ([k 0])
               (when (and (< k 16) (< i len))
                 (define ch (string-ref tmpl i))
                 (cond
                   [(and (char=? ch #\\)
                         (< (+ i 1) len)
                         (char=? (string-ref tmpl (+ i 1)) #\[))
                    (set! chunks (cons "\\[" chunks))
                    (set! i (+ i 2))
                    (inner (+ k 1))]
                   [(char=? ch #\[)
                    (define close (bounded-find-char tmpl #\] (+ i 1) len))
                    (if close
                        (begin
                          (set! chunks (cons (rewrite-slot (substring tmpl (+ i 1) close)) chunks))
                          (set! i (+ close 1))
                          (inner (+ k 1)))
                        (begin
                          (set! chunks (cons "[" chunks))
                          (set! i (+ i 1))
                          (inner (+ k 1))))]
                   [else
                    (set! chunks (cons (substring tmpl i (+ i 1)) chunks))
                    (set! i (+ i 1))
                    (inner (+ k 1))])))))
          (safe-string-append (safe-reverse chunks)))))

  (define (param-bound-false? raw-v env)
    (and (pair? raw-v)
         (eq? (car raw-v) 'param-ref)
         (let ([b (assq (cadr raw-v) env)])
           (and b
                (pair? (cdr b))
                (eq? (cadr b) 'arg-lit)
                (eq? (caddr b) #f)))))

  (define (param-val-ok? raw-v v env)
    (or (not (and (pair? raw-v) (eq? (car raw-v) 'param-ref)))
        (not (eq? v #f))
        (param-bound-false? raw-v env)))

  (define (errors-unchanged-ok? v raw-v env)
    (if (and (pair? raw-v) (eq? (car raw-v) 'param-ref))
        (let ([b (assq (cadr raw-v) env)])
          (if (and b (pair? (cdr b)) (eq? (cadr b) 'arg-lit))
              '(#t)
              '()))
        '(#t)))

  (define (lower-cond ca rtok [env '()])
    (define tag (car ca))
    (cond
      [(eq? tag 'cond-and)
       (define subs (map (lambda (sub) (lower-cond sub rtok env)) (cdr ca)))
       (and (not (memq #f subs)) (cons 'and subs))]
      [(eq? tag 'cond-or)
       (define subs (map (lambda (sub) (lower-cond sub rtok env)) (cdr ca)))
       (and (not (memq #f subs)) (cons 'or subs))]
      [(eq? tag 'cond-not)
       (define sub (lower-cond (cadr ca) rtok env))
       (and sub (list 'not sub))]
      [(eq? tag 'cond-prop-is)
       (define raw-v (caddr ca))
       (define v (resolve-param-val raw-v env rtok))
       (and (param-val-ok? raw-v v env)
            (list 'prop-is (normalize-id (cadr ca)) v))]
      [(eq? tag 'cond-prop-gt)
       (list 'prop-gt (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
      [(eq? tag 'cond-prop-lt)
       (list 'prop-lt (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
      [(eq? tag 'cond-prop-gte)
       (list 'prop-gte (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
      [(eq? tag 'cond-prop-lte)
       (list 'prop-lte (normalize-id (cadr ca)) (lower-num-operand (caddr ca) env))]
      [(eq? tag 'cond-thing-prop)
       (define owner-str (list-ref ca 1))
       (define psym (normalize-id (list-ref ca 2)))
       (define op (list-ref ca 3))
       (define raw-rhs (list-ref ca 4))
       (define resolved-owner (resolve-param-thing-ref (list owner-str) env))
       (cond
         [(eq? resolved-owner 'target)
          (cond
            [(eq? op 'eq)
             (define v (resolve-param-val raw-rhs env rtok))
             (and (param-val-ok? raw-rhs v env)
                  (list 'prop-is psym v))]
            [(eq? op 'gt) (list 'prop-gt psym (lower-num-operand raw-rhs env))]
            [(eq? op 'lt) (list 'prop-lt psym (lower-num-operand raw-rhs env))]
            [(eq? op 'gte) (list 'prop-gte psym (lower-num-operand raw-rhs env))]
            [(eq? op 'lte) (list 'prop-lte psym (lower-num-operand raw-rhs env))]
            [else (fail-tok rtok "Unsupported property comparison.")])]
         [else
          (define tsym (words->id resolved-owner))
          (if (not (hash-has-key? things-hash tsym))
              (fail-tok rtok (string-append "Unknown thing in condition: " (symbol->string tsym)))
              (if (eq? op 'eq)
                  (let ([v (resolve-param-val raw-rhs env rtok)])
                    (and (param-val-ok? raw-rhs v env)
                         (list 'thing-prop-is tsym psym v)))
                  (list 'thing-prop-cmp op tsym psym (lower-num-operand raw-rhs env))))])]
      [(eq? tag 'cond-flag-is)
       (define raw-v (caddr ca))
       (define v (resolve-param-val raw-v env rtok))
       (and (param-val-ok? raw-v v env)
            (list 'flag-is (normalize-id (cadr ca)) v))]
      [(eq? tag 'cond-flag-cmp)
       (list 'flag-cmp (cadr ca) (normalize-id (caddr ca)) (lower-num-operand (cadddr ca) env))]
      [(eq? tag 'cond-count-kind)
       (define ctok (list-ref ca 1))
       (define ksym (resolve-kind (list-ref ca 2) ctok))
       (define raw-scope (list-ref ca 3))
       (define op (list-ref ca 4))
       (define rhs (lower-num-operand (list-ref ca 5) env))
       (define scope
         (cond
           [(and (pair? raw-scope) (eq? (car raw-scope) 'room))
            (define rsym (words->id (cadr raw-scope)))
            (if (hash-has-key? rooms-hash rsym)
                (list 'room rsym)
                (fail-tok ctok (string-append "Unknown room in count condition: " (symbol->string rsym))))]
           [else raw-scope]))
       (and ksym scope (list 'count-kind-cmp op ksym scope rhs))]
      [(eq? tag 'cond-thing-in)
       (define st-tok (list-ref ca 1))
       (define neg? (list-ref ca 2))
       (define twords (resolve-param-thing-ref (list-ref ca 3) env))
       (define tsym (if (eq? twords 'target) #f (words->id twords)))
       (define rsym (words->id (list-ref ca 4)))
       (cond
         [(not (hash-has-key? rooms-hash rsym))
          (fail-tok st-tok (string-append "Unknown room in condition: " (symbol->string rsym)))]
         [(not tsym)
          (fail-tok st-tok "Expected thing reference in room condition.")]
         [else
          (define base (list 'thing-in-room tsym rsym))
          (if neg? (list 'not base) base)])]
      [(eq? tag 'cond-target-owned)
       (if (cadr ca) '(not (target-owned)) '(target-owned))]
      [(eq? tag 'cond-carrying)
       (define neg? (cadr ca))
       (define base (list 'carrying (words->id (caddr ca))))
       (if neg? (list 'not base) base)]
      [(eq? tag 'cond-in)
       (define neg? (cadr ca))
       (define base (list 'in-room (words->id (caddr ca))))
       (if neg? (list 'not base) base)]
      [(eq? tag 'cond-flag)
       (define neg? (cadr ca))
       (if neg?
           (list 'flag-not (normalize-id (caddr ca)))
           (list 'flag-is (normalize-id (caddr ca)) #t))]
      [else
       (fail-tok rtok "Unsupported condition form.")]))

  (define (lower-eff e [env '()] [stack '()])
    (define etag (car e))
    (cond
      [(eq? etag 'eff-refuse)
       (list 'refuse (list-ref e 1) (subst-template-params (list-ref e 2) env))]
      [(eq? etag 'eff-say)
       (list 'say (subst-template-params (list-ref e 1) env))]
      [(eq? etag 'eff-set)
       (define etok (list-ref e 3))
       (define raw-v (list-ref e 2))
       (define has-param-val? (and (pair? raw-v) (eq? (car raw-v) 'param-ref)))
       (define v (resolve-param-val raw-v env etok))
       (and (or (not has-param-val?) (not (null? (errors-unchanged-ok? v raw-v env))))
            (list 'set-flag (normalize-id (list-ref e 1)) v))]
      [(eq? etag 'eff-set-prop)
       (define etok (list-ref e 3))
       (define raw-v (list-ref e 2))
       (define v (resolve-param-val raw-v env etok))
       (and (param-val-ok? raw-v v env)
            (list 'set-prop (normalize-id (list-ref e 1)) v))]
      [(eq? etag 'eff-set-thing-prop)
       (define etok (list-ref e 4))
       (define resolved-ref (resolve-param-thing-ref (list-ref e 2) env))
       (define raw-v (list-ref e 3))
       (define v (resolve-param-val raw-v env etok))
       (and (param-val-ok? raw-v v env)
            (cond
              [(eq? resolved-ref 'target)
               (list 'set-prop (normalize-id (list-ref e 1)) v)]
              [else
               (define tsym (words->id resolved-ref))
               (if (hash-has-key? things-hash tsym)
                   (list 'set-thing-prop tsym (normalize-id (list-ref e 1)) v)
                   (fail-tok etok (string-append "Unknown thing in set effect: " (symbol->string tsym))))]))]
      [(eq? etag 'eff-relate)
       (define resolved-other (resolve-param-thing-ref (list-ref e 1) env))
       (if (eq? resolved-other 'target)
           (fail-tok (list-ref e 3) "Cannot relate target to target.")
           (list 'relate-target (words->id (list-ref e 2)) (words->id resolved-other)))]
      [(eq? etag 'eff-relate-ref)
       (define resolved-subj (resolve-param-thing-ref (list-ref e 1) env))
       (define resolved-other (resolve-param-thing-ref (list-ref e 2) env))
       (if (eq? resolved-subj 'target)
           (if (eq? resolved-other 'target)
               (fail-tok (list-ref e 4) "Cannot relate target to target.")
               (list 'relate-target (words->id (list-ref e 3)) (words->id resolved-other)))
           (fail-tok (list-ref e 4) "Relate subject must resolve to target."))]
      [(eq? etag 'eff-unrelate)
       (define resolved-other (resolve-param-thing-ref (list-ref e 1) env))
       (if (eq? resolved-other 'target)
           (fail-tok (list-ref e 3) "Cannot unrelate target from target.")
           (list 'unrelate-target (words->id (list-ref e 2)) (words->id resolved-other)))]
      [(eq? etag 'eff-unrelate-ref)
       (define resolved-subj (resolve-param-thing-ref (list-ref e 1) env))
       (define resolved-other (resolve-param-thing-ref (list-ref e 2) env))
       (if (eq? resolved-subj 'target)
           (if (eq? resolved-other 'target)
               (fail-tok (list-ref e 4) "Cannot unrelate target from target.")
               (list 'unrelate-target (words->id (list-ref e 3)) (words->id resolved-other)))
           (fail-tok (list-ref e 4) "Unrelate subject must resolve to target."))]
      [(eq? etag 'eff-record-revision)
       (list 'record-revision)]
      [(eq? etag 'eff-create)
       (define ksym (resolve-kind (list-ref e 1) (list-ref e 3)))
       (define rsym (and (list-ref e 2) (words->id (list-ref e 2))))
       (and ksym (list 'create-entity ksym rsym))]
      [(eq? etag 'eff-delete)
       (list 'delete-target)]
      [(eq? etag 'eff-delete-ref)
       (define resolved-subj (resolve-param-thing-ref (list-ref e 1) env))
       (define etok (list-ref e 2))
       (if (eq? resolved-subj 'target)
           (list 'delete-target)
           (let ([tsym (words->id resolved-subj)])
             (if (hash-has-key? things-hash tsym)
                 (list 'delete-thing tsym)
                 (fail-tok etok (string-append "Unknown thing in delete effect: " (symbol->string tsym))))))]
      [(eq? etag 'eff-teleport)
       (list 'teleport (list-ref e 1) (list-ref e 2))]
      [(eq? etag 'eff-open-screen)
       (define kind-words (list-ref e 3))
       (define etok (list-ref e 4))
       (define resolved-kind (and kind-words (resolve-kind kind-words etok)))
       (if (and kind-words (not resolved-kind))
           #f
           (list 'open-screen
                 (list-ref e 1)
                 (list-ref e 2)
                 (if resolved-kind (symbol->string resolved-kind) "")))]
      [(or (eq? etag 'eff-inc-flag) (eq? etag 'eff-dec-flag))
       (list (if (eq? etag 'eff-inc-flag) 'inc-flag 'dec-flag)
             (normalize-id (list-ref e 1))
             (lower-num-operand (list-ref e 2) env)
             (and (list-ref e 3) (lower-num-operand (list-ref e 3) env)))]
      [(eq? etag 'eff-clamp-flag)
       (list 'clamp-flag
             (normalize-id (list-ref e 1))
             (lower-num-operand (list-ref e 2) env)
             (lower-num-operand (list-ref e 3) env))]
      [(or (eq? etag 'eff-inc-prop) (eq? etag 'eff-dec-prop))
       (define raw-target (resolve-param-thing-ref (list-ref e 1) env))
       (define etok (list-ref e 5))
       (define tsym (if (eq? raw-target 'target) #f (words->id raw-target)))
       (if (and tsym (not (hash-has-key? things-hash tsym)))
           (fail-tok etok (string-append "Unknown thing in arithmetic effect: " (symbol->string tsym)))
           (list (if (eq? etag 'eff-inc-prop) 'inc-prop 'dec-prop)
                 tsym
                 (normalize-id (list-ref e 2))
                 (lower-num-operand (list-ref e 3) env)
                 (and (list-ref e 4) (lower-num-operand (list-ref e 4) env))))]
      [(eq? etag 'eff-clamp-prop)
       (define raw-target (resolve-param-thing-ref (list-ref e 1) env))
       (define etok (list-ref e 5))
       (define tsym (if (eq? raw-target 'target) #f (words->id raw-target)))
       (if (and tsym (not (hash-has-key? things-hash tsym)))
           (fail-tok etok (string-append "Unknown thing in clamp effect: " (symbol->string tsym)))
           (list 'clamp-prop
                 tsym
                 (normalize-id (list-ref e 2))
                 (lower-num-operand (list-ref e 3) env)
                 (lower-num-operand (list-ref e 4) env)))]
      [(eq? etag 'eff-roll)
       (list 'roll-flag (normalize-id (list-ref e 1)) (list-ref e 2) (list-ref e 3))]
      [(eq? etag 'eff-move-player)
       (define rsym (words->id (list-ref e 1)))
       (define etok (list-ref e 2))
       (if (hash-has-key? rooms-hash rsym)
           (list 'move-player rsym)
           (fail-tok etok (string-append "Unknown room in move player effect: " (symbol->string rsym))))]
      [(eq? etag 'eff-move-thing)
       (define raw-subj (resolve-param-thing-ref (list-ref e 1) env))
       (define dest-type (list-ref e 2))
       (define raw-room (list-ref e 3))
       (define etok (list-ref e 4))
       (define tsym (if (eq? raw-subj 'target) #f (words->id raw-subj)))
       (define rsym (and raw-room (words->id raw-room)))
       (cond
         [(and tsym (not (hash-has-key? things-hash tsym)))
          (fail-tok etok (string-append "Unknown thing in move/remove effect: " (symbol->string tsym)))]
         [(and (eq? dest-type 'room) (not (and rsym (hash-has-key? rooms-hash rsym))))
          (fail-tok etok (string-append "Unknown destination room in move effect: " (if rsym (symbol->string rsym) "")))]
         [else
          (list 'move-thing tsym dest-type rsym)])]
      [(eq? etag 'eff-if)
       (define etok (list-ref e 4))
       (define lc (lower-cond (list-ref e 1) etok env))
       (define lt (and lc (lower-eff (list-ref e 2) env stack)))
       (define le (if (and lt (list-ref e 3)) (lower-eff (list-ref e 3) env stack) #f))
       (and lc lt (or (not (list-ref e 3)) le) (list 'if-eff lc lt le))]
      [(eq? etag 'eff-call-raw)
       (define ctok (list-ref e 1))
       (define raw-toks (list-ref e 2))
       (define-values (psym td rem-toks) (phrase-prefix-match phrases-hash raw-toks))
       (cond
         [(not psym)
          (fail-tok ctok (string-append "Unknown rule effect or phrase: '" (tok-val->str ctok) "'."))]
         [(or (memq psym stack) (>= (length stack) 16))
          (fail-tok ctok (string-append "Recursive 'To' phrase call detected for '" (symbol->string psym) "'."))]
         [else
          (define-values (raw-args args-ok?) (parse-call-args rem-toks ctok fail-tok))
          (define params (list-ref td 3))
          (cond
            [(not args-ok?) #f]
            [(not (= (length raw-args) (length params)))
             (fail-tok ctok
                       (string-append "Phrase '" (words->display (list-ref td 2))
                                      "' expects " (number->string (length params))
                                      " argument(s), got " (number->string (length raw-args)) "."))]
            [else
             (define resolved-args
               (map (lambda (arg)
                      (cond
                        [(and (pair? arg) (eq? (car arg) 'arg-words))
                         (define ws (cadr arg))
                         (define b (and (= (length ws) 1) (assq (normalize-id (car ws)) env)))
                         (if b (cdr b) (list 'arg-ref ws))]
                        [else arg]))
                    raw-args))
             (define sub-env (map cons params resolved-args))
             (define next-stack (cons psym stack))
             (let loop-body ([es (list-ref td 4)] [eacc '()])
               (cond
                 [(null? es)
                  (define rev (reverse eacc))
                  (if (null? (cdr rev)) (car rev) (cons 'seq rev))]
                 [else
                  (define sub-eff (lower-eff (car es) sub-env next-stack))
                  (and sub-eff (loop-body (cdr es) (cons sub-eff eacc)))]))])])]
      [else #f]))

  (run-iterative
   (lambda () (and ok? (pair? rs)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) ok? (pair? rs))
         (define r (car rs))
         (set! rs (cdr rs))
         (set! counter (+ counter 1))
         (define rtok (list-ref r 1))
         (define phase (list-ref r 2))
         (define raw-v (list-ref r 3))
         (define verb (if (or (eq? raw-v '*) (eq? raw-v 'any)) raw-v (normalize-verb-gerund raw-v)))
         (define raw-target (list-ref r 4))
         (define target-spec
           (cond
             [(eq? raw-target 'any) 'any]
             [(eq? (car raw-target) 'cardinal)
              (list 'id (cadr raw-target))]
             [(memq (car raw-target) '(indef-name ref-name))
              (define sym (words->id (cadr raw-target)))
              (cond
                [(hash-has-key? kinds-hash sym) (list 'kind sym)]
                [(and (eq? (car raw-target) 'indef-name)
                      (hash-has-key? kinds-hash (singularize-kind-token sym)))
                 (list 'kind (singularize-kind-token sym))]
                [else (list 'id sym)])]
             [else 'any]))
         (define raw-indirect (if (> (length r) 7) (list-ref r 7) #f))
         (define-values (ind-cond ind-bonus)
           (cond
             [(not raw-indirect) (values #f 0)]
             [(memq (car raw-indirect) '(indef-name ref-name))
              (define sym (words->id (cadr raw-indirect)))
              (cond
                [(hash-has-key? kinds-hash sym)
                 (values (list 'indirect-is-kind sym) 2)]
                [(and (eq? (car raw-indirect) 'indef-name)
                      (hash-has-key? kinds-hash (singularize-kind-token sym)))
                 (values (list 'indirect-is-kind (singularize-kind-token sym)) 2)]
                [else
                 (values (list 'indirect-is sym) 3)])]
             [else (values #f 0)]))
         (define raw-conds (list-ref r 5))
         (define has-cond? (pair? raw-conds))
         (define base-cond-expr
           (if (null? raw-conds)
               #t
               (lower-cond (car raw-conds) rtok)))
         (define cond-expr
           (and base-cond-expr
                (cond
                  [(not ind-cond) base-cond-expr]
                  [(eq? base-cond-expr #t) ind-cond]
                  [(and (pair? base-cond-expr) (eq? (car base-cond-expr) 'and))
                   (cons 'and (cons ind-cond (cdr base-cond-expr)))]
                  [else (list 'and ind-cond base-cond-expr)])))
         (define eff-expr
           (and cond-expr
                (let loop-e ([es (list-ref r 6)] [eacc '()])
                  (cond
                    [(null? es)
                     (define rev (reverse eacc))
                     (if (null? (cdr rev)) (car rev) (cons 'seq rev))]
                    [else
                     (define lowered (lower-eff (car es)))
                     (and lowered (loop-e (cdr es) (cons lowered eacc)))]))))
         (cond
           [eff-expr
            (define score
              (cond
                [(and (pair? target-spec) (eq? (car target-spec) 'id)) 10]
                [(and (pair? target-spec) (eq? (car target-spec) 'kind)) 5]
                [else 0]))
            (define rid (string->symbol (string-append "rule-" (number->string counter))))
            (set! acc (cons (rule-def rid phase verb target-spec cond-expr eff-expr
                                      (+ score (if has-cond? 1 0) ind-bonus))
                            acc))
            (inner (+ k 1))]
           [else (set! ok? #f)])))))

  (define (effect-has-record-revision? eff)
    (cond
      [(not (pair? eff)) #f]
      [(eq? (car eff) 'record-revision) #t]
      [(eq? (car eff) 'seq) (ormap effect-has-record-revision? (cdr eff))]
      [(eq? (car eff) 'if-eff)
       (or (effect-has-record-revision? (caddr eff))
           (and (pair? (cdddr eff)) (cadddr eff) (effect-has-record-revision? (cadddr eff))))]
      [else #f]))

  (define (rule-covers-versioned-kind? r vk)
    (and (eq? (rule-def-phase r) 'carry-out)
         (memq (rule-def-verb r) '(update * any))
         (effect-has-record-revision? (rule-def-effect r))
         (let ([ts (rule-def-target-spec r)])
           (or (eq? ts 'any)
               (eq? ts '*)
               (and (pair? ts)
                    (eq? (car ts) 'kind)
                    (world-kind-is-a? compile-spec vk (normalize-id (cadr ts))))))))

  (when ok?
    (for-each
     (lambda (vk)
       (unless (ormap (lambda (r) (rule-covers-versioned-kind? r vk)) acc)
         (set! counter (+ counter 1))
         (define rid (string->symbol (string-append "rule-" (number->string counter))))
         (set! acc (cons (rule-def rid 'carry-out 'update (list 'kind vk) #t '(record-revision) 0) acc))))
     versioned-kinds))

  (define (resolve-allow-target raw-t)
    (cond
      [(eq? raw-t 'any-target) (values 'any "everything" #t)]
      [else
       (define ttok (car raw-t))
       (define ws (cdr raw-t))
       (define sym (words->id ws))
       (define sing (singularize-kind-token sym))
       (define disp (words->display ws))
       (cond
         [(hash-has-key? kinds-hash sym) (values (list 'kind sym) disp #t)]
         [(hash-has-key? kinds-hash sing) (values (list 'kind sing) disp #t)]
         [(hash-has-key? rooms-hash sym) (values (list 'id sym) disp #t)]
         [(hash-has-key? things-hash sym) (values (list 'id sym) disp #t)]
         [else
          (fail-tok ttok (string-append "Unknown target '" disp "' in Allow policy."))
          (values #f #f #f)])]))

  (define (target-spec-key ts)
    (cond
      [(eq? ts 'any) "any"]
      [(and (pair? ts) (eq? (car ts) 'kind)) (string-append "kind:" (symbol->string (cadr ts)))]
      [(and (pair? ts) (eq? (car ts) 'id)) (string-append "id:" (symbol->string (cadr ts)))]
      [else "other"]))

  (define (union-role-syms existing incoming)
    (let loop ([rs incoming] [acc existing])
      (if (null? rs)
          acc
          (loop (cdr rs)
                (if (memq (car rs) acc) acc (append acc (list (car rs))))))))

  (define (role->cond rsym)
    (cond
      [(eq? rsym 'owners) '(flag-is owner #t)]
      [(eq? rsym 'editors) '(flag-is editor #t)]
      [(eq? rsym 'admins) '(flag-is admin #t)]
      [(eq? rsym 'super-admins) '(flag-is super-admin #t)]
      [else #f]))

  (define (scope-spec-key sc)
    (cond
      [(not sc) "global"]
      [(and (pair? sc) (eq? (car sc) 'room))
       (string-append "room:" (symbol->string (cadr sc)))]
      [(and (pair? sc) (eq? (car sc) 'route))
       (string-append "route:" (cadr sc))]
      [else "other"]))

  (define (scope-label-suffix sc)
    (cond
      [(not sc) ""]
      [(and (pair? sc) (eq? (car sc) 'room))
       (define rvec (hash-ref rooms-hash (cadr sc) #f))
       (string-append " in " (if rvec (vector-ref rvec 0) (symbol->string (cadr sc))))]
      [(and (pair? sc) (eq? (car sc) 'route))
       (string-append " on " (cadr sc))]
      [else ""]))

  (define (scope->cond sc)
    (cond
      [(not sc) #f]
      [(and (pair? sc) (eq? (car sc) 'room))
       (list 'target-in-room (cadr sc))]
      [(and (pair? sc) (eq? (car sc) 'route))
       (list 'route-matches (cadr sc))]
      [else #f]))

  (define (resolve-allow-scope raw-sc)
    (cond
      [(not raw-sc) (values #f #t)]
      [(eq? (car raw-sc) 'room-scope)
       (define stok (list-ref raw-sc 1))
       (define rwords (list-ref raw-sc 2))
       (define rsym (words->id rwords))
       (if (hash-has-key? rooms-hash rsym)
           (values (list 'room rsym) #t)
           (begin
             (fail-tok stok (string-append "Unknown room '" (words->display rwords) "' in Allow policy scope."))
             (values #f #f)))]
      [(eq? (car raw-sc) 'route-scope)
       (values (list 'route (list-ref raw-sc 2)) #t)]
      [else (values #f #t)]))

  (when ok?
    (define policy-map (hash))
    (define policy-order-rev '())
    (define (add-policy! verb ts label roles scope)
      (define tkey (target-spec-key ts))
      (define skey (scope-spec-key scope))
      (define pkey (string-append (symbol->string verb) "|" tkey "|" skey))
      (if (hash-has-key? policy-map pkey)
          (let ([entry (hash-ref policy-map pkey)])
            (vector-set! entry 3 (union-role-syms (vector-ref entry 3) roles)))
          (begin
            (set! policy-order-rev (cons pkey policy-order-rev))
            (set! policy-map (hash-set policy-map pkey (vector verb ts label roles scope))))))
    (for-each
     (lambda (stmt)
       (when ok?
         (define roles (list-ref stmt 2))
         (define verbs (list-ref stmt 3))
         (define targets (list-ref stmt 4))
         (define raw-scope (if (> (length stmt) 5) (list-ref stmt 5) #f))
         (define-values (scope sc-ok?) (resolve-allow-scope raw-scope))
         (if (not sc-ok?)
             (set! ok? #f)
             (for-each
              (lambda (raw-t)
                (when ok?
                  (define-values (ts label t-ok?) (resolve-allow-target raw-t))
                  (if (not t-ok?)
                      (set! ok? #f)
                      (for-each (lambda (v) (add-policy! v ts label roles scope)) verbs))))
              targets))))
     allow-stmts-raw)
    (when ok?
      (define policy-keys (reverse policy-order-rev))
      (for-each
       (lambda (pkey)
         (define entry (hash-ref policy-map pkey))
         (when (eq? (vector-ref entry 0) 'update)
           (define ts (vector-ref entry 1))
           (define label (vector-ref entry 2))
           (define roles (vector-ref entry 3))
           (define scope (vector-ref entry 4))
           (define tkey (target-spec-key ts))
           (define skey (scope-spec-key scope))
           (for-each
            (lambda (pv)
              (define pv-key (string-append (symbol->string pv) "|" tkey "|" skey))
              (unless (hash-has-key? policy-map pv-key)
                (add-policy! pv ts label roles scope)))
            '(publish unpublish archive))))
       policy-keys)
      (define all-policy-keys (reverse policy-order-rev))
      (when (box? allow-policies-box)
        (set-box! allow-policies-box
                  (safe-map (lambda (pkey)
                              (define entry (hash-ref policy-map pkey))
                              (allow-policy-def (vector-ref entry 0)
                                                (vector-ref entry 1)
                                                (vector-ref entry 2)
                                                (vector-ref entry 3)
                                                (vector-ref entry 4)))
                            all-policy-keys)))
      (define (policy-excluded-preds verb ts scope)
        (define acc-rev '())
        (for-each
         (lambda (other-pkey)
           (define other-entry (hash-ref policy-map other-pkey))
           (define other-verb (vector-ref other-entry 0))
           (define other-ts (vector-ref other-entry 1))
           (define other-scope (vector-ref other-entry 4))
           (when (and (eq? other-verb verb)
                      (equal? other-scope scope))
             (cond
               [(eq? ts 'any)
                (cond
                  [(and (pair? other-ts) (eq? (car other-ts) 'kind))
                   (set! acc-rev (cons (list 'target-is-kind (cadr other-ts)) acc-rev))]
                  [(and (pair? other-ts) (eq? (car other-ts) 'id))
                   (set! acc-rev (cons (list 'target-is (cadr other-ts)) acc-rev))])]
               [(and (pair? ts) (eq? (car ts) 'kind))
                (define k1 (cadr ts))
                (cond
                  [(and (pair? other-ts) (eq? (car other-ts) 'kind)
                        (not (eq? (cadr other-ts) k1))
                        (world-kind-is-a? compile-spec (cadr other-ts) k1))
                   (set! acc-rev (cons (list 'target-is-kind (cadr other-ts)) acc-rev))]
                  [(and (pair? other-ts) (eq? (car other-ts) 'id))
                   (define oid (cadr other-ts))
                   (define tvec (hash-ref things-hash oid #f))
                   (when (or (not tvec)
                             (world-kind-is-a? compile-spec (vector-ref tvec 0) k1))
                     (set! acc-rev (cons (list 'target-is oid) acc-rev)))])])))
         all-policy-keys)
        (reverse acc-rev))
      (define (wrap-policy-cond base-cond verb ts scope excl-preds)
        (define c1
          (if (null? excl-preds)
              base-cond
              (let ([excl-or (if (null? (cdr excl-preds))
                                 (car excl-preds)
                                 (cons 'or excl-preds))])
                (list 'and base-cond (list 'not excl-or)))))
        (define sc-pred (scope->cond scope))
        (define c2 (if sc-pred (list 'and sc-pred c1) c1))
        (if (and (eq? verb 'search) (eq? ts 'any) (pair? excl-preds))
            (list 'and '(action-has-target) c2)
            c2))
      (for-each
       (lambda (pkey)
         (define entry (hash-ref policy-map pkey))
         (define verb (vector-ref entry 0))
         (define ts (vector-ref entry 1))
         (define label (vector-ref entry 2))
         (define roles (vector-ref entry 3))
         (define scope (vector-ref entry 4))
         (define sc-suffix (scope-label-suffix scope))
         (define prio-bonus (if scope 2 0))
         (unless (memq 'anyone roles)
           (define excl-preds (policy-excluded-preds verb ts scope))
           (define cond-401 (wrap-policy-cond '(flag-not authenticated) verb ts scope excl-preds))
           (set! counter (+ counter 1))
           (define rid-401 (string->symbol (string-append "rule-" (number->string counter))))
           (define msg-401 (string-append "Authentication required to " (symbol->string verb) " " label sc-suffix "."))
           (set! acc (cons (rule-def rid-401 'before verb ts cond-401 (list 'refuse 401 msg-401) (+ 15 prio-bonus)) acc))
           (unless (memq 'users roles)
             (define preds
               (let loop-p ([rs roles] [pacc '()])
                 (if (null? rs)
                     (reverse pacc)
                     (let ([c (role->cond (car rs))])
                       (loop-p (cdr rs) (if c (cons c pacc) pacc))))))
             (when (pair? preds)
               (define allowed-pred (if (null? (cdr preds)) (car preds) (cons 'or preds)))
               (define cond-403 (wrap-policy-cond (list 'and '(flag-is authenticated #t) (list 'not allowed-pred))
                                                  verb ts scope excl-preds))
               (define msg-403 (string-append "Insufficient permissions to " (symbol->string verb) " " label sc-suffix "."))
               (set! counter (+ counter 1))
               (define rid-403 (string->symbol (string-append "rule-" (number->string counter))))
               (set! acc (cons (rule-def rid-403 'before verb ts cond-403 (list 'refuse 403 msg-403) (+ 14 prio-bonus)) acc))))))
       all-policy-keys)))
  (and ok? (safe-reverse acc)))

(define (validate-understand-pattern pat utok fail-tok)
  (define len (string-length pat))
  (let loop ([i 0] [slots 0])
    (cond
      [(>= i len) #t]
      [(char=? (string-ref pat i) #\[)
       (define close (bounded-find-char pat #\] (+ i 1) len))
       (cond
         [(not close)
          (fail-tok utok "Unclosed '[' in Understand pattern.")
          #f]
         [(>= slots 2)
          (fail-tok utok "Understand pattern supports at most two [...] slots.")
          #f]
         [else
          (define sname (str-downcase (str-trim (substring pat (+ i 1) close))))
          (if (member sname '("something" "thing" "someone" "person" "room" "noun" "text"))
              (loop (+ close 1) (+ slots 1))
              (begin
                (fail-tok utok (string-append "Unknown slot '[" sname "]' in Understand pattern."))
                #f))])]
      [else (loop (+ i 1) slots)])))

(define (lower-understand-target raw-t kinds-hash)
  (cond
    [(not raw-t) #f]
    [(eq? (car raw-t) 'cardinal) (cadr raw-t)]
    [(memq (car raw-t) '(indef-name ref-name))
     (define sym (words->id (cadr raw-t)))
     (cond
       [(hash-has-key? kinds-hash sym) sym]
       [(and (eq? (car raw-t) 'indef-name)
             (hash-has-key? kinds-hash (singularize-kind-token sym)))
        (singularize-kind-token sym)]
       [else sym])]
    [else #f]))

(define (lower-understand-rules! understand-raw kinds-hash rooms-hash things-hash fail-tok)
  (define us understand-raw)
  (define acc '())
  (define ok? #t)
  (run-iterative
   (lambda () (and ok? (pair? us)))
   (lambda ()
     (let inner ([k 0])
       (when (and (< k 16) ok? (pair? us))
         (define u (car us))
         (set! us (cdr us))
         (define utok (list-ref u 1))
         (define pat (list-ref u 2))
         (define vraw (list-ref u 3))
         (define dir-raw (list-ref u 4))
         (define ind-raw (list-ref u 5))
         (cond
           [(not (validate-understand-pattern pat utok fail-tok))
            (set! ok? #f)]
           [vraw
            (define verb (normalize-verb-gerund vraw))
            (define direct (lower-understand-target dir-raw kinds-hash))
            (define indirect (lower-understand-target ind-raw kinds-hash))
            (set! acc (cons (understand-def pat verb direct indirect) acc))
            (inner (+ k 1))]
           [else
            (define sym (lower-understand-target dir-raw kinds-hash))
            (if (or (hash-has-key? things-hash sym)
                    (hash-has-key? rooms-hash sym)
                    (hash-has-key? kinds-hash sym))
                (begin
                  (set! acc (cons (understand-def pat #f sym #f) acc))
                  (inner (+ k 1)))
                (begin
                  (fail-tok utok (string-append "Unknown Understand target: " (symbol->string sym)))
                  (set! ok? #f)))])))))
  (and ok? (safe-reverse acc)))
