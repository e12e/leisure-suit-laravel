#lang racket/base

;; Single-source tutorial handbook generator for examples/webapp-tutorial.lsl.
;;
;; Reads docs/tutorial/README.md and docs/tutorial/00-*.md..11-*.md as the
;; canonical source of truth and synchronizes the generated WikiPage block
;; between `# BEGIN GENERATED TUTORIAL HANDBOOK` and
;; `# END GENERATED TUTORIAL HANDBOOK` inside examples/webapp-tutorial.lsl.

(require racket/cmdline
         racket/file
         racket/list
         racket/path
         racket/runtime-path
         racket/string)

(provide
 BEGIN-MARKER
 END-MARKER
 generate-tutorial-wiki-block
 check-tutorial-wiki-in-sync?
 sync-tutorial-wiki!)

(define-runtime-path scripts-dir ".")

(define BEGIN-MARKER "# BEGIN GENERATED TUTORIAL HANDBOOK")
(define END-MARKER "# END GENERATED TUTORIAL HANDBOOK")

(struct chapter-meta (filename entity-name slug short-label portals related) #:transparent)

(define KNOWN-CHAPTERS
  (list
   (chapter-meta "00-quickstart-wiki.md"
                 "Quickstart Chapter"
                 "chapter-00-quickstart-wiki"
                 "00. Quickstart"
                 '("[Blog & Wiki](lsl://world/blog-wiki/site)"
                   "[Corporate Wiki](lsl://world/corporate-wiki/)")
                 '())
   (chapter-meta "01-installation.md"
                 "Installation Chapter"
                 "chapter-01-installation"
                 "01. Installation"
                 '()
                 '())
   (chapter-meta "02-lifecycle-and-rulebooks.md"
                 "Lifecycle Chapter"
                 "chapter-02-lifecycle-rulebooks"
                 "02. Lifecycle"
                 '()
                 '())
   (chapter-meta "03-routing-and-middleware.md"
                 "Routing Chapter"
                 "chapter-03-routing-middleware"
                 "03. Routing"
                 '()
                 '())
   (chapter-meta "04-models-database-and-search.md"
                 "Models Chapter"
                 "chapter-04-models-db-search"
                 "04. Models & Search"
                 '()
                 '())
   (chapter-meta "05-frontend-modes-and-graphics.md"
                 "Frontend Chapter"
                 "chapter-05-frontend-modes-graphics"
                 "05. Frontend Modes"
                 '()
                 '())
   (chapter-meta "06-authentication-and-deployment.md"
                 "Auth Chapter"
                 "chapter-06-auth-deployment"
                 "06. Auth & Deployment"
                 '()
                 '())
   (chapter-meta "07-testing.md"
                 "Testing Chapter"
                 "chapter-07-testing"
                 "07. Testing"
                 '("[Tiny LinkedIn](lsl://world/tiny-linkedin/lobby)")
                 '())
   (chapter-meta "08-rss-reader.md"
                 "RSS Reader Chapter"
                 "chapter-08-rss-reader"
                 "08. RSS Reader"
                 '("[RSS Reader](lsl://world/rss-reader/inbox)")
                 '())
   (chapter-meta "09-chirper.md"
                 "Chirper Chapter"
                 "chapter-09-chirper"
                 "09. Chirper"
                 '("[Chirper](lsl://world/chirper/chirps)")
                 '())
   (chapter-meta "10-interactive-blog-comments-rss.md"
                 "Workshop Chapter"
                 "chapter-10-blog-comments-rss"
                 "10. Blog, Comments & RSS"
                 '()
                 '("[[hello-workshop|Hello Workshop]]"
                   "[[feed-architecture|RSS 2.0 Feed Architecture]]"
                   "[[comment-moderation|Comment Thread Policies]]"))
   (chapter-meta "11-nsfw-high-performance-catalog.md"
                 "NSFW Storefront Chapter"
                 "chapter-11-nsfw-catalog"
                 "11. NSFW Storefront"
                 '("[NextStar For Workgroups](lsl://world/nsfw-catalog/catalog)")
                 '())))

(define SHOWCASE-PORTALS
  '("[Blog & Wiki](lsl://world/blog-wiki/site)"
    "[Corporate Wiki](lsl://world/corporate-wiki/)"
    "[Tiny LinkedIn](lsl://world/tiny-linkedin/lobby)"
    "[RSS Reader](lsl://world/rss-reader/inbox)"
    "[Chirper](lsl://world/chirper/chirps)"
    "[NextStar For Workgroups](lsl://world/nsfw-catalog/catalog)"))

(define (normalize-lf s)
  (string-replace (string-replace s "\r\n" "\n") "\r" "\n"))

(define (escape-lsl-string s)
  (define out (open-output-string))
  (for ([ch (in-string (normalize-lf s))])
    (cond
      [(char=? ch #\\) (write-string "\\\\" out)]
      [(char=? ch #\") (write-string "\\\"" out)]
      [(char=? ch #\newline) (write-string "\\n" out)]
      [(char=? ch #\tab) (write-string "\\t" out)]
      [else (write-char ch out)]))
  (get-output-string out))

(define (collapse-whitespace s)
  (string-trim (regexp-replace* #px"\\s+" s " ")))

(define (truncate-clean s max-len)
  (define trimmed (collapse-whitespace s))
  (if (<= (string-length trimmed) max-len)
      trimmed
      (let* ([cut (substring trimmed 0 (max 1 (- max-len 3)))]
             [last-space
              (let loop ([i (- (string-length cut) 1)])
                (cond
                  [(< i (quotient max-len 2)) #f]
                  [(char=? (string-ref cut i) #\space) i]
                  [else (loop (- i 1))]))])
        (string-append (string-trim (if last-space (substring cut 0 last-space) cut)) "..."))))

(define (strip-markdown-inline s)
  (let* ([s1 (regexp-replace* #px"\\[([^\\]]+)\\]\\([^\\)]+\\)" s "\\1")]
         [s2 (regexp-replace* #px"\\[\\[[^\\]|]+\\|([^\\]]+)\\]\\]" s1 "\\1")]
         [s3 (regexp-replace* #px"\\[\\[([^\\]]+)\\]\\]" s2 "\\1")]
         [s4 (string-replace s3 "**" "")]
         [s5 (string-replace s4 "*" "")]
         [s6 (string-replace s5 "`" "")])
    (collapse-whitespace s6)))

(define (rewrite-tutorial-links s file->slug)
  ;; Convert markdown links to sibling tutorial .md files into [[slug|label]] wikilinks.
  (define s1
    (regexp-replace*
     #px"\\[([^\\]]+)\\]\\(([0-9]{2}-[A-Za-z0-9_-]+\\.md)\\)"
     s
     (lambda (_all label target-file)
       (define slug (hash-ref file->slug target-file #f))
       (if slug
           (format "[[~a|~a]]" slug label)
           label))))
  ;; Normalize relative links outside docs/tutorial/ into plain references.
  (define s2
    (regexp-replace*
     #px"\\[([^\\]]+)\\]\\(\\.\\./SELF_HOSTING\\.md\\)"
     s1
     "`docs/SELF_HOSTING.md`"))
  (regexp-replace*
   #px"\\[([^\\]]+)\\]\\(\\.\\./\\.\\./([^\\)]+)\\)"
   s2
   "`\\2`"))

(define (split-lines s)
  (string-split (normalize-lf s) "\n" #:trim? #f))

(define (extract-h1 lines fallback)
  (or (for/or ([ln (in-list lines)])
        (define m (regexp-match #px"^#\\s+(.+)$" ln))
        (and m (collapse-whitespace (cadr m))))
      fallback))

(define (fence-delimiter? line)
  (regexp-match? #px"^\\s*(```|~~~)" line))

(define (table-separator-line? line)
  (regexp-match? #px"^\\|\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)+\\|?\\s*$" (string-trim line)))

(define (parse-table-cells line)
  (define trimmed (string-trim line))
  (define inner
    (let* ([a (if (string-prefix? trimmed "|") (substring trimmed 1) trimmed)]
           [b (if (string-suffix? a "|") (substring a 0 (- (string-length a) 1)) a)])
      b))
  ;; Split on unescaped `|` characters so `\|` inside Markdown tables stays intact.
  (define len (string-length inner))
  (let loop ([i 0] [buf '()] [cells '()])
    (cond
      [(>= i len)
       (define final-cell (string-trim (list->string (reverse buf))))
       (reverse (cons final-cell cells))]
      [(and (char=? (string-ref inner i) #\\)
            (< (+ i 1) len)
            (char=? (string-ref inner (+ i 1)) #\|))
       (loop (+ i 2) (cons #\| buf) cells)]
      [(char=? (string-ref inner i) #\|)
       (define cell (string-trim (list->string (reverse buf))))
       (loop (+ i 1) '() (cons cell cells))]
      [else
       (loop (+ i 1) (cons (string-ref inner i) buf) cells)])))

;; Split a markdown document into:
;;   - h1 title
;;   - lead lines (after H1, before first `## `)
;;   - list of (cons heading-text body-lines) for each `## ` section
(define (parse-markdown-sections md-text fallback-title)
  (define lines (split-lines md-text))
  (define title (extract-h1 lines fallback-title))
  (let loop ([rest lines]
             [seen-h1? #f]
             [in-fence? #f]
             [current-heading #f]
             [lead-rev '()]
             [sec-lines-rev '()]
             [sections-rev '()])
    (cond
      [(null? rest)
       (define final-sections
         (if current-heading
             (cons (cons current-heading (reverse sec-lines-rev)) sections-rev)
             sections-rev))
       (values title (reverse lead-rev) (reverse final-sections))]
      [else
       (define ln (car rest))
       (cond
         [(and (not in-fence?) (not seen-h1?) (regexp-match? #px"^#\\s+" ln))
          (loop (cdr rest) #t #f current-heading lead-rev sec-lines-rev sections-rev)]
         [(fence-delimiter? ln)
          (if current-heading
              (loop (cdr rest) seen-h1? (not in-fence?) current-heading
                    lead-rev (cons ln sec-lines-rev) sections-rev)
              (loop (cdr rest) seen-h1? (not in-fence?) current-heading
                    (cons ln lead-rev) sec-lines-rev sections-rev))]
         [(and (not in-fence?) (regexp-match #px"^##\\s+(.+)$" ln))
          => (lambda (m)
               (define next-sections
                 (if current-heading
                     (cons (cons current-heading (reverse sec-lines-rev)) sections-rev)
                     sections-rev))
               (loop (cdr rest) #t #f (collapse-whitespace (cadr m))
                     lead-rev '() next-sections))]
         [current-heading
          (loop (cdr rest) seen-h1? in-fence? current-heading
                lead-rev (cons ln sec-lines-rev) sections-rev)]
         [else
          (loop (cdr rest) seen-h1? in-fence? current-heading
                (cons ln lead-rev) sec-lines-rev sections-rev)])])))

;; Extract clean paragraphs (non-fence, non-table, non-bullet, non-hr, non-heading)
(define (extract-prose-paragraphs lines)
  (let loop ([rest lines]
             [in-fence? #f]
             [cur '()]
             [acc '()])
    (define (flush-cur)
      (if (null? cur)
          acc
          (cons (collapse-whitespace (string-join (reverse cur) " ")) acc)))
    (cond
      [(null? rest) (reverse (flush-cur))]
      [else
       (define ln (car rest))
       (define tr (string-trim ln))
       (cond
         [(fence-delimiter? ln)
          (loop (cdr rest) (not in-fence?) '() (flush-cur))]
         [in-fence?
          (loop (cdr rest) #t cur acc)]
         [(or (string=? tr "")
              (string=? tr "---")
              (string-prefix? tr "#")
              (string-prefix? tr "|")
              (regexp-match? #px"^[-*]\\s+" tr)
              (regexp-match? #px"^[0-9]+\\.\\s+" tr))
          (loop (cdr rest) #f '() (flush-cur))]
         [else
          (loop (cdr rest) #f (cons tr cur) acc)])])))

;; Extract top-level bullet / numbered items from lines (outside fences)
(define (extract-list-items lines max-items)
  (let loop ([rest lines] [in-fence? #f] [acc '()])
    (cond
      [(or (null? rest) (>= (length acc) max-items))
       (reverse acc)]
      [else
       (define ln (car rest))
       (define tr (string-trim ln))
       (cond
         [(fence-delimiter? ln)
          (loop (cdr rest) (not in-fence?) acc)]
         [in-fence?
          (loop (cdr rest) #t acc)]
         [(regexp-match #px"^(?:[-*]|[0-9]+\\.)\\s+(.+)$" tr)
          => (lambda (m)
               (loop (cdr rest) #f (cons (collapse-whitespace (cadr m)) acc)))]
         [else
          (loop (cdr rest) #f acc)])])))

;; Extract compact key->value summaries from the first markdown table in lines
(define (extract-table-rows lines max-rows)
  (let loop ([rest lines] [in-fence? #f] [seen-sep? #f] [acc '()])
    (cond
      [(or (null? rest) (>= (length acc) max-rows))
       (reverse acc)]
      [else
       (define ln (car rest))
       (define tr (string-trim ln))
       (cond
         [(fence-delimiter? ln)
          (loop (cdr rest) (not in-fence?) seen-sep? acc)]
         [in-fence?
          (loop (cdr rest) #t seen-sep? acc)]
         [(table-separator-line? tr)
          (loop (cdr rest) #f #t acc)]
         [(and seen-sep? (string-prefix? tr "|"))
          (define cells (parse-table-cells tr))
          (if (>= (length cells) 2)
              (loop (cdr rest) #f #t (cons cells acc))
              (loop (cdr rest) #f #t acc))]
         [(and seen-sep? (not (string-prefix? tr "|")) (not (string=? tr "")))
          (reverse acc)]
         [else
          (loop (cdr rest) #f seen-sep? acc)])])))

;; Extract subheadings (`### ...`) inside a section
(define (extract-h3-headings lines)
  (let loop ([rest lines] [in-fence? #f] [acc '()])
    (cond
      [(null? rest) (reverse acc)]
      [else
       (define ln (car rest))
       (cond
         [(fence-delimiter? ln) (loop (cdr rest) (not in-fence?) acc)]
         [in-fence? (loop (cdr rest) #t acc)]
         [(regexp-match #px"^###\\s+(.+)$" ln)
          => (lambda (m) (loop (cdr rest) #f (cons (collapse-whitespace (cadr m)) acc)))]
         [else (loop (cdr rest) #f acc)])])))

;; Extract first compact fenced code block (up to max-lines lines) if available
(define (extract-first-compact-fence lines max-lines)
  (let loop ([rest lines] [in-fence? #f] [lang ""] [buf '()])
    (cond
      [(null? rest) #f]
      [else
       (define ln (car rest))
       (cond
         [(and (not in-fence?) (regexp-match #px"^\\s*```\\s*([A-Za-z0-9_-]*)" ln))
          => (lambda (m) (loop (cdr rest) #t (cadr m) '()))]
         [(and in-fence? (regexp-match? #px"^\\s*```\\s*$" ln))
          (define body (reverse buf))
          (if (and (pair? body) (<= (length body) max-lines))
              (cons lang body)
              (loop (cdr rest) #f "" '()))]
         [in-fence?
          (loop (cdr rest) #t lang (cons ln buf))]
         [else
          (loop (cdr rest) #f "" '())])])))

(define (first-sentence s)
  (define plain (strip-markdown-inline s))
  (define m (regexp-match #px"^(.+?\\.)(?:\\s|$)" plain))
  (truncate-clean (if m (cadr m) plain) 155))

(define (summarize-section heading sec-lines file->slug)
  (define paras (extract-prose-paragraphs sec-lines))
  (define items (extract-list-items sec-lines 4))
  (define table-rows (extract-table-rows sec-lines 4))
  (define h3s (extract-h3-headings sec-lines))
  (define parts '())
  (when (pair? paras)
    (set! parts
          (cons (truncate-clean (rewrite-tutorial-links (car paras) file->slug) 280) parts)))
  (cond
    [(pair? items)
     (define bullet-block
       (string-join
        (for/list ([it (in-list items)])
          (string-append "- " (truncate-clean (rewrite-tutorial-links it file->slug) 170)))
        "\n"))
     (set! parts (cons bullet-block parts))]
    [(pair? table-rows)
     (define row-block
       (string-join
        (for/list ([cells (in-list table-rows)])
          (define c1 (truncate-clean (rewrite-tutorial-links (car cells) file->slug) 60))
          (define rest-val
            (cond
              [(<= (length cells) 3) (last cells)]
              [else (string-join (cdr cells) " | ")]))
          (define c2 (truncate-clean (rewrite-tutorial-links rest-val file->slug) 150))
          (format "- **~a**: ~a" c1 c2))
        "\n"))
     (set! parts (cons row-block parts))]
    [(pair? h3s)
     (define h3-block
       (string-join
        (for/list ([h (in-list (take h3s (min 5 (length h3s))))])
          (string-append "- " h))
        "\n"))
     (set! parts (cons h3-block parts))])
  (if (null? parts)
      (format "## ~a" heading)
      (string-append "## " heading "\n\n" (string-join (reverse parts) "\n\n"))))

(define (discover-chapters docs-dir)
  (define known-by-file
    (for/hash ([cm (in-list KNOWN-CHAPTERS)])
      (values (chapter-meta-filename cm) cm)))
  (define md-files
    (sort
     (for/list ([p (in-list (directory-list docs-dir #:build? #f))]
                #:when (regexp-match? #px"^[0-9]{2}-.+\\.md$" (path->string p)))
       (path->string p))
     string<?))
  (for/list ([fname (in-list md-files)])
    (or (hash-ref known-by-file fname #f)
        (let* ([stem (regexp-replace #px"\\.md$" fname "")]
               [num (substring stem 0 2)]
               [slug (string-append "chapter-" stem)]
               [entity (format "Tutorial Chapter ~a" num)]
               [short (format "~a. ~a" num stem)])
          (chapter-meta fname entity slug short '() '())))))

(define (build-index-entry docs-dir chapters file->slug)
  (define readme-path (build-path docs-dir "README.md"))
  (define md (file->string readme-path))
  (define-values (title lead sections)
    (parse-markdown-sections md "Tutorial Handbook: PHP Laravel to Leisure Suit Laravel"))
  (define lead-paras (extract-prose-paragraphs lead))
  (define intro-text
    (if (pair? lead-paras)
        (truncate-clean (rewrite-tutorial-links (car lead-paras) file->slug) 420)
        "Complete chapter-by-chapter Leisure Suit Laravel handbook derived from docs/tutorial/."))

  ;; Pull topic summaries from the Chapter Index table in README.md when present.
  (define idx-sec (assoc "Chapter Index" sections))
  (define topic-by-file (make-hash))
  (when idx-sec
    (for ([ln (in-list (cdr idx-sec))])
      (define m (regexp-match #px"\\(([0-9]{2}-[A-Za-z0-9_-]+\\.md)\\)" ln))
      (when m
        (define cells (parse-table-cells ln))
        (when (>= (length cells) 2)
          (hash-set! topic-by-file (cadr m) (truncate-clean (cadr cells) 140))))))

  (define chapter-bullets
    (for/list ([cm (in-list chapters)])
      (define c-md (file->string (build-path docs-dir (chapter-meta-filename cm))))
      (define c-title (extract-h1 (split-lines c-md) (chapter-meta-short-label cm)))
      (define topic (hash-ref topic-by-file (chapter-meta-filename cm) #f))
      (if topic
          (format "- [[~a|~a]] — ~a" (chapter-meta-slug cm) c-title topic)
          (format "- [[~a|~a]]" (chapter-meta-slug cm) c-title))))

  ;; Pull Quick Verification snippet from README.md if present.
  (define prereq-sec (assoc "Prerequisites and Quick Verification" sections))
  (define prereq-fence
    (and prereq-sec (extract-first-compact-fence (cdr prereq-sec) 10)))
  (define prereq-block
    (if prereq-fence
        (string-append "### Quick Verification\n\n```"
                       (car prereq-fence)
                       "\n"
                       (string-join (cdr prereq-fence) "\n")
                       "\n```")
        ""))

  (define body-parts
    (filter
     non-empty-string?
     (list
      (format "## ~a" title)
      intro-text
      (string-append "### Chapters\n\n" (string-join chapter-bullets "\n"))
      (string-append "### Live Showcase Worlds\n\n- "
                     (string-join SHOWCASE-PORTALS " | "))
      prereq-block
      "Canonical source: `docs/tutorial/README.md` (synced via `scripts/sync-tutorial-wiki.rkt`).")))

  (define body (string-join body-parts "\n\n"))
  (define desc
    (format "Master handbook index synced from docs/tutorial/README.md (~a chapters)."
            (length chapters)))
  (string-append
   (format "Tutorial Index is a WikiPage in Wiki Stack with title \"~a\" and slug \"tutorial-index\" and body \"~a\" and published true.\n"
           (escape-lsl-string title)
           (escape-lsl-string body))
   (format "The description of Tutorial Index is \"~a\"."
           (escape-lsl-string desc))))

(define (build-chapter-entry docs-dir chapters idx file->slug)
  (define cm (list-ref chapters idx))
  (define fname (chapter-meta-filename cm))
  (define md (file->string (build-path docs-dir fname)))
  (define-values (title lead sections)
    (parse-markdown-sections md (chapter-meta-short-label cm)))
  (define lead-paras (extract-prose-paragraphs lead))
  (define lead-text
    (if (pair? lead-paras)
        (truncate-clean (rewrite-tutorial-links (car lead-paras) file->slug) 380)
        ""))

  (define section-summaries
    (for/list ([sec (in-list (take sections (min 6 (length sections))))])
      (summarize-section (car sec) (cdr sec) file->slug)))

  (define nav-links
    (filter
     non-empty-string?
     (list
      (if (> idx 0)
          (let ([prev (list-ref chapters (- idx 1))])
            (format "Prev: [[~a|~a]]"
                    (chapter-meta-slug prev)
                    (chapter-meta-short-label prev)))
          "")
      (if (< (+ idx 1) (length chapters))
          (let ([nxt (list-ref chapters (+ idx 1))])
            (format "Next: [[~a|~a]]"
                    (chapter-meta-slug nxt)
                    (chapter-meta-short-label nxt)))
          "")
      "[[tutorial-index|Handbook Index]]")))

  (define footer-lines
    (filter
     non-empty-string?
     (list
      (if (pair? (chapter-meta-portals cm))
          (string-append "- Live showcase: " (string-join (chapter-meta-portals cm) " | "))
          "")
      (if (pair? (chapter-meta-related cm))
          (string-append "- Related workshop pages: " (string-join (chapter-meta-related cm) ", "))
          "")
      (string-append "- " (string-join nav-links " | "))
      (format "- Canonical source: `docs/tutorial/~a`" fname))))

  (define body-parts
    (filter
     non-empty-string?
     (append
      (list lead-text)
      section-summaries
      (list (string-append "### Navigation\n\n" (string-join footer-lines "\n"))))))

  (define body (string-join body-parts "\n\n"))
  (define desc
    (if (pair? lead-paras)
        (first-sentence (car lead-paras))
        (format "Tutorial chapter synced from docs/tutorial/~a." fname)))

  (string-append
   (format "~a is a WikiPage in Wiki Stack with title \"~a\" and slug \"~a\" and body \"~a\" and published true.\n"
           (chapter-meta-entity-name cm)
           (escape-lsl-string title)
           (escape-lsl-string (chapter-meta-slug cm))
           (escape-lsl-string body))
   (format "The description of ~a is \"~a\"."
           (chapter-meta-entity-name cm)
           (escape-lsl-string desc))))

(define (generate-tutorial-wiki-block [repo-root (simplify-path (build-path scripts-dir 'up))])
  (define docs-dir (build-path repo-root "docs" "tutorial"))
  (unless (directory-exists? docs-dir)
    (error 'sync-tutorial-wiki "Tutorial directory not found: ~a" docs-dir))
  (define chapters (discover-chapters docs-dir))
  (when (null? chapters)
    (error 'sync-tutorial-wiki "No chapter markdown files found in ~a" docs-dir))
  (define file->slug
    (for/hash ([cm (in-list chapters)])
      (values (chapter-meta-filename cm) (chapter-meta-slug cm))))
  (define entries
    (cons (build-index-entry docs-dir chapters file->slug)
          (for/list ([idx (in-range (length chapters))])
            (build-chapter-entry docs-dir chapters idx file->slug))))
  (string-append
   BEGIN-MARKER "\n"
   "# Generated by scripts/sync-tutorial-wiki.rkt from docs/tutorial/*.md.\n"
   "# Do not hand-edit between these markers; edit docs/tutorial/ and re-run sync.\n\n"
   (string-join entries "\n\n")
   "\n"
   END-MARKER))

(define (replace-generated-block source-text generated-block)
  (define norm (normalize-lf source-text))
  (define begin-pos (regexp-match-positions (regexp (regexp-quote BEGIN-MARKER)) norm))
  (define end-pos (regexp-match-positions (regexp (regexp-quote END-MARKER)) norm))
  (unless (and begin-pos end-pos (< (cdar begin-pos) (caar end-pos)))
    (error 'sync-tutorial-wiki
           "Missing or malformed markers (~a / ~a) in target file"
           BEGIN-MARKER
           END-MARKER))
  (string-append
   (substring norm 0 (caar begin-pos))
   generated-block
   (substring norm (cdar end-pos))))

(define (check-tutorial-wiki-in-sync? [repo-root (simplify-path (build-path scripts-dir 'up))])
  (define target-path (build-path repo-root "examples" "webapp-tutorial.lsl"))
  (define current (normalize-lf (file->string target-path)))
  (define expected (replace-generated-block current (generate-tutorial-wiki-block repo-root)))
  (string=? current expected))

(define (sync-tutorial-wiki! #:mode [mode 'write]
                             #:repo-root [repo-root (simplify-path (build-path scripts-dir 'up))])
  (define target-path (build-path repo-root "examples" "webapp-tutorial.lsl"))
  (unless (file-exists? target-path)
    (error 'sync-tutorial-wiki "Target file not found: ~a" target-path))
  (define raw (file->string target-path))
  (define current (normalize-lf raw))
  (define generated (generate-tutorial-wiki-block repo-root))
  (define updated (replace-generated-block current generated))
  (define in-sync? (string=? current updated))
  (cond
    [(eq? mode 'check)
     (if in-sync?
         (begin
           (printf "[ok] examples/webapp-tutorial.lsl is in sync with docs/tutorial/*.md\n")
           #t)
         (begin
           (eprintf "[fail] examples/webapp-tutorial.lsl is out of sync with docs/tutorial/*.md\n")
           (eprintf "Run: racket scripts/sync-tutorial-wiki.rkt --write\n")
           #f))]
    [else
     (define use-crlf? (string-contains? raw "\r\n"))
     (define to-write (if use-crlf? (string-replace updated "\n" "\r\n") updated))
     (unless in-sync?
       (call-with-output-file target-path
         (lambda (out) (write-string to-write out))
         #:exists 'truncate/replace))
     (printf "[ok] Synced tutorial handbook into examples/webapp-tutorial.lsl (~a)\n"
             (if in-sync? "already up to date" "updated"))
     #t]))

(module+ main
  (define mode 'write)
  (command-line
   #:program "sync-tutorial-wiki.rkt"
   #:once-any
   [("--write") "Generate and write tutorial WikiPages into examples/webapp-tutorial.lsl (default)."
                (set! mode 'write)]
   [("--check") "Verify examples/webapp-tutorial.lsl is in sync with docs/tutorial/*.md (exit non-zero on drift)."
                (set! mode 'check)])
  (define ok? (sync-tutorial-wiki! #:mode mode))
  (exit (if ok? 0 1)))
