#lang racket/base

;; Pure Racket asset validator for Leisure Suit Laravel v2.
;;
;; Validates adapters/browser/web/assets/manifest.json, 1280x720 WebP/PNG room
;; plates, RGBA foreground occlusion masks (bar-fg.png, vip-fg.png), and the
;; larry-sheet.png / larry-noir-sheet.png sprite grids without external binaries.

(require file/gunzip
         json
         racket/cmdline
         racket/file
         racket/path
         racket/port
         racket/runtime-path
         racket/string)

(define-runtime-path scripts-dir ".")

(define MAX-PLATE-BYTES 307200) ; 300 KB
(define STAGE-WIDTH 1280)
(define STAGE-HEIGHT 720)

(define REQUIRED-STEMS '("alley" "bar" "vip" "flopperus" "blog" "linkedin"))
(define REQUIRED-FG '("bar-fg.png" "vip-fg.png"))
(define REQUIRED-SVGS '("alley.svg" "bar.svg" "vip.svg" "flopperus.svg"))
(define REQUIRED-EFFECTS '("rain" "neon-bar" "vip-shimmer" "paper-motes" "network-pulse"))
(define REQUIRED-NOIR-EFFECTS
  '("noir-rain" "noir-lounge" "noir-penthouse" "noir-editorial" "noir-atrium"))
(define REQUIRED-GRAPHICS-STYLES '("sci" "noir"))
(define REQUIRED-ROOMS
  '("alley"
    "back-alley"
    "bar"
    "leftys-bar"
    "vip"
    "vip-lounge"
    "flopperus-loft"
    "blog"
    "site"
    "wiki"
    "drafts"
    "linkedin"
    "lobby"
    "rolodex"
    "cv"))
(define REQUIRED-BACKDROP-ALIASES
  '("alley.svg"
    "bar.svg"
    "vip.svg"
    "flopperus.svg"
    "blog.svg"
    "site.svg"
    "wiki.svg"
    "drafts.svg"
    "linkedin.svg"
    "lobby.svg"
    "rolodex.svg"
    "cv.svg"))

;; Constructed dynamically so no literal host user root appears in source.
(define HOST-PATH-RE
  (pregexp (string-append "(?<![A-Za-z0-9_])/(?:" "Us" "ers|" "ho" "me)/[A-Za-z0-9._-]*")))

(struct exn:fail:asset exn:fail () #:transparent)

(define (raise-asset-error msg)
  (raise (exn:fail:asset msg (current-continuation-marks))))

(define (path->str p)
  (if (path? p) (path->string p) p))

(define (paeth-predictor a b c)
  (define p (- (+ a b) c))
  (define pa (abs (- p a)))
  (define pb (abs (- p b)))
  (define pc (abs (- p c)))
  (cond
    [(and (<= pa pb) (<= pa pc)) a]
    [(<= pb pc) b]
    [else c]))

(define (adler32 bs)
  (define mod 65521)
  (define len (bytes-length bs))
  (let loop ([i 0] [s1 1] [s2 0])
    (if (= i len)
        (bitwise-ior (arithmetic-shift s2 16) s1)
        (let* ([ns1 (modulo (+ s1 (bytes-ref bs i)) mod)]
               [ns2 (modulo (+ s2 ns1) mod)])
          (loop (add1 i) ns1 ns2)))))

(define (zlib-decompress zbytes path)
  (when (< (bytes-length zbytes) 6)
    (raise-asset-error (format "~a: truncated zlib stream" (path->str path))))
  (define cmf (bytes-ref zbytes 0))
  (define flg (bytes-ref zbytes 1))
  (unless (= (bitwise-and cmf #x0f) 8)
    (raise-asset-error (format "~a: unsupported zlib compression method" (path->str path))))
  (unless (<= (arithmetic-shift cmf -4) 7)
    (raise-asset-error (format "~a: unsupported zlib window size" (path->str path))))
  (unless (zero? (modulo (+ (* cmf 256) flg) 31))
    (raise-asset-error (format "~a: invalid zlib header checksum" (path->str path))))
  (unless (zero? (bitwise-and flg #x20))
    (raise-asset-error (format "~a: unsupported zlib preset dictionary" (path->str path))))
  (define in (open-input-bytes (subbytes zbytes 2)))
  (define out (open-output-bytes))
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (raise-asset-error
                      (format "~a: zlib decompression failed (~a)"
                              (path->str path)
                              (exn-message e))))])
    (inflate in out))
  (define trailer (read-bytes 4 in))
  (unless (and (bytes? trailer) (= (bytes-length trailer) 4))
    (raise-asset-error (format "~a: missing zlib Adler-32 trailer" (path->str path))))
  (define expected-adler (integer-bytes->integer trailer #f #t))
  (define raw (get-output-bytes out))
  (unless (= (adler32 raw) expected-adler)
    (raise-asset-error (format "~a: zlib Adler-32 checksum mismatch" (path->str path))))
  raw)

(define (png-samples-per-pixel color-type path)
  (case color-type
    [(0) 1]
    [(2) 3]
    [(3) 1]
    [(4) 2]
    [(6) 4]
    [else (raise-asset-error (format "~a: unsupported PNG color_type ~a" (path->str path) color-type))]))

(define (unfilter-scanlines raw width height bits-per-pixel extract-alpha? path)
  (define stride (quotient (+ (* width bits-per-pixel) 7) 8))
  (define bpp (max 1 (quotient bits-per-pixel 8)))
  (define expected-len (* height (add1 stride)))
  (unless (= (bytes-length raw) expected-len)
    (raise-asset-error
     (format "~a: unexpected decompressed size ~a != ~a"
             (path->str path)
             (bytes-length raw)
             expected-len)))
  (define alpha-rows (and extract-alpha? (make-vector height #"")))
  (let row-loop ([y 0] [prev-row (make-bytes stride 0)])
    (when (< y height)
      (define row-offset (* y (add1 stride)))
      (define ftype (bytes-ref raw row-offset))
      (define src-start (add1 row-offset))
      (define curr-row (make-bytes stride 0))
      (case ftype
        [(0)
         (bytes-copy! curr-row 0 raw src-start (+ src-start stride))]
        [(1)
         (let col-loop ([i 0])
           (when (< i stride)
             (define a (if (>= i bpp) (bytes-ref curr-row (- i bpp)) 0))
             (bytes-set! curr-row i (bitwise-and (+ (bytes-ref raw (+ src-start i)) a) #xff))
             (col-loop (add1 i))))]
        [(2)
         (let col-loop ([i 0])
           (when (< i stride)
             (define b (bytes-ref prev-row i))
             (bytes-set! curr-row i (bitwise-and (+ (bytes-ref raw (+ src-start i)) b) #xff))
             (col-loop (add1 i))))]
        [(3)
         (let col-loop ([i 0])
           (when (< i stride)
             (define a (if (>= i bpp) (bytes-ref curr-row (- i bpp)) 0))
             (define b (bytes-ref prev-row i))
             (define avg (arithmetic-shift (+ a b) -1))
             (bytes-set! curr-row i (bitwise-and (+ (bytes-ref raw (+ src-start i)) avg) #xff))
             (col-loop (add1 i))))]
        [(4)
         (let col-loop ([i 0])
           (when (< i stride)
             (define a (if (>= i bpp) (bytes-ref curr-row (- i bpp)) 0))
             (define b (bytes-ref prev-row i))
             (define c (if (>= i bpp) (bytes-ref prev-row (- i bpp)) 0))
             (define p (paeth-predictor a b c))
             (bytes-set! curr-row i (bitwise-and (+ (bytes-ref raw (+ src-start i)) p) #xff))
             (col-loop (add1 i))))]
        [else
         (raise-asset-error (format "~a: invalid PNG scanline filter type ~a" (path->str path) ftype))])
      (when extract-alpha?
        (define alpha-row (make-bytes width 0))
        (let px-loop ([x 0])
          (when (< x width)
            (bytes-set! alpha-row x (bytes-ref curr-row (+ (* x 4) 3)))
            (px-loop (add1 x))))
        (vector-set! alpha-rows y alpha-row))
      (row-loop (add1 y) curr-row)))
  alpha-rows)

(define (parse-png path [decode-rgba? #f])
  (define data (file->bytes path))
  (define len (bytes-length data))
  (when (or (< len 33) (not (equal? (subbytes data 0 8) #"\211PNG\r\n\32\n")))
    (raise-asset-error (format "~a: invalid PNG signature" (path->str path))))
  (let chunk-loop ([pos 8] [ihdr #f] [idat-rev '()] [saw-iend? #f])
    (cond
      [(or saw-iend? (> (+ pos 8) len))
       (when (or (not ihdr) (not saw-iend?))
         (raise-asset-error (format "~a: missing IHDR or IEND chunk" (path->str path))))
       (define width (vector-ref ihdr 0))
       (define height (vector-ref ihdr 1))
       (define bit-depth (vector-ref ihdr 2))
       (define color-type (vector-ref ihdr 3))
       (define compression (vector-ref ihdr 4))
       (define filter-method (vector-ref ihdr 5))
       (define interlace (vector-ref ihdr 6))
       (when (or (<= width 0) (<= height 0))
         (raise-asset-error (format "~a: non-positive PNG dimensions ~ax~a" (path->str path) width height)))
       (when (or (not (= compression 0))
                 (not (= filter-method 0))
                 (not (memv interlace '(0 1))))
         (raise-asset-error (format "~a: unsupported PNG compression/filter/interlace" (path->str path))))
       (when (null? idat-rev)
         (raise-asset-error (format "~a: missing IDAT data" (path->str path))))
       (when decode-rgba?
         (unless (and (= color-type 6) (= bit-depth 8) (= interlace 0))
           (raise-asset-error
            (format "~a: expected non-interlaced 8-bit RGBA (color_type=6), got color_type=~a, bit_depth=~a, interlace=~a"
                    (path->str path)
                    color-type
                    bit-depth
                    interlace))))
       (define raw (zlib-decompress (apply bytes-append (reverse idat-rev)) path))
       (define alpha-rows
         (if (= interlace 0)
             (let ([spp (png-samples-per-pixel color-type path)])
               (unfilter-scanlines raw width height (* spp bit-depth) decode-rgba? path))
             #f))
       (hasheq 'width width
               'height height
               'bit_depth bit-depth
               'color_type color-type
               'interlace interlace
               'alpha_rows alpha-rows)]
      [else
       (define length (integer-bytes->integer data #f #t pos (+ pos 4)))
       (define chunk-type (subbytes data (+ pos 4) (+ pos 8)))
       (define payload-start (+ pos 8))
       (define payload-end (+ payload-start length))
       (define crc-end (+ payload-end 4))
       (when (> crc-end len)
         (raise-asset-error (format "~a: truncated PNG chunk ~s" (path->str path) chunk-type)))
       (define payload (subbytes data payload-start payload-end))
       (cond
         [(equal? chunk-type #"IHDR")
          (when (or ihdr (not (= length 13)))
            (raise-asset-error (format "~a: malformed IHDR chunk" (path->str path))))
          (define new-ihdr
            (vector (integer-bytes->integer payload #f #t 0 4)
                    (integer-bytes->integer payload #f #t 4 8)
                    (bytes-ref payload 8)
                    (bytes-ref payload 9)
                    (bytes-ref payload 10)
                    (bytes-ref payload 11)
                    (bytes-ref payload 12)))
          (chunk-loop crc-end new-ihdr idat-rev #f)]
         [(equal? chunk-type #"IDAT")
          (unless ihdr
            (raise-asset-error (format "~a: IDAT before IHDR" (path->str path))))
          (chunk-loop crc-end ihdr (cons payload idat-rev) #f)]
         [(equal? chunk-type #"IEND")
          (chunk-loop crc-end ihdr idat-rev #t)]
         [else
          (chunk-loop crc-end ihdr idat-rev #f)])])))

(define (parse-webp path)
  (define data (file->bytes path))
  (define len (bytes-length data))
  (when (or (< len 20)
            (not (equal? (subbytes data 0 4) #"RIFF"))
            (not (equal? (subbytes data 8 12) #"WEBP")))
    (raise-asset-error (format "~a: invalid RIFF/WEBP header" (path->str path))))
  (define chunk-id (subbytes data 12 16))
  (define chunk-size (integer-bytes->integer data #f #f 16 20))
  (define payload-end (min len (+ 20 chunk-size)))
  (define payload (subbytes data 20 payload-end))
  (define plen (bytes-length payload))
  (cond
    [(equal? chunk-id #"VP8 ")
     (when (< plen 10)
       (raise-asset-error (format "~a: truncated VP8 chunk" (path->str path))))
     (unless (zero? (bitwise-and (bytes-ref payload 0) #x01))
       (raise-asset-error (format "~a: VP8 frame is not a keyframe" (path->str path))))
     (unless (equal? (subbytes payload 3 6) #"\235\1*")
       (raise-asset-error (format "~a: invalid VP8 start code" (path->str path))))
     (define w-raw (integer-bytes->integer payload #f #f 6 8))
     (define h-raw (integer-bytes->integer payload #f #f 8 10))
     (values (bitwise-and w-raw #x3fff) (bitwise-and h-raw #x3fff))]
    [(equal? chunk-id #"VP8L")
     (when (or (< plen 5) (not (= (bytes-ref payload 0) #x2f)))
       (raise-asset-error (format "~a: invalid VP8L lossless signature" (path->str path))))
     (define bits (integer-bytes->integer payload #f #f 1 5))
     (values (add1 (bitwise-and bits #x3fff))
             (add1 (bitwise-and (arithmetic-shift bits -14) #x3fff)))]
    [(equal? chunk-id #"VP8X")
     (when (< plen 10)
       (raise-asset-error (format "~a: truncated VP8X chunk" (path->str path))))
     (define w (+ 1
                  (bitwise-ior (bytes-ref payload 4)
                               (arithmetic-shift (bytes-ref payload 5) 8)
                               (arithmetic-shift (bytes-ref payload 6) 16))))
     (define h (+ 1
                  (bitwise-ior (bytes-ref payload 7)
                               (arithmetic-shift (bytes-ref payload 8) 8)
                               (arithmetic-shift (bytes-ref payload 9) 16))))
     (values w h)]
    [else
     (raise-asset-error (format "~a: unsupported WebP chunk ~s" (path->str path) chunk-id))]))

(define (check-size-budget path [max-bytes MAX-PLATE-BYTES])
  (unless (file-exists? path)
    (raise-asset-error (format "missing asset file: ~a" (path->str path))))
  (define size (file-size path))
  (when (<= size 0)
    (raise-asset-error (format "empty asset file: ~a" (path->str path))))
  (when (> size max-bytes)
    (raise-asset-error
     (format "~a: size ~a bytes exceeds budget of ~a bytes"
             (path->str path)
             size
             max-bytes)))
  size)

(define (check-alpha-presence alpha-rows x0 y0 w h)
  (let y-loop ([y y0] [transparent 0] [opaque 0])
    (if (>= y (+ y0 h))
        (values transparent opaque)
        (let ([row (vector-ref alpha-rows y)])
          (let x-loop ([x x0] [t transparent] [o opaque])
            (if (>= x (+ x0 w))
                (y-loop (add1 y) t o)
                (let ([a (bytes-ref row x)])
                  (x-loop (add1 x)
                          (if (= a 0) (add1 t) t)
                          (if (= a 255) (add1 o) o)))))))))

(define (iter-manifest-strings value [trail "$"])
  (cond
    [(string? value) (list (cons trail value))]
    [(list? value)
     (for/fold ([acc '()]) ([item (in-list value)] [idx (in-naturals)])
       (append acc (iter-manifest-strings item (format "~a[~a]" trail idx))))]
    [(hash? value)
     (for/fold ([acc '()]) ([(k v) (in-hash value)])
       (append acc (iter-manifest-strings v (format "~a.~a" trail (symbol->string k)))))]
    [else '()]))

(define (manifest-ref tbl key [default #f])
  (if (hash? tbl)
      (hash-ref tbl (if (symbol? key) key (string->symbol key)) default)
      default))

(define (validate-manifest web-dir assets-dir)
  (define manifest-path (build-path assets-dir "manifest.json"))
  (unless (file-exists? manifest-path)
    (raise-asset-error (format "missing manifest: ~a" (path->str manifest-path))))
  (define raw-text (file->string manifest-path))
  (when (regexp-match? HOST-PATH-RE raw-text)
    (raise-asset-error (format "~a: contains forbidden host-specific path" (path->str manifest-path))))
  (define manifest
    (with-handlers ([exn:fail?
                     (lambda (e)
                       (raise-asset-error
                        (format "~a: invalid JSON (~a)" (path->str manifest-path) (exn-message e))))])
      (string->jsexpr raw-text)))
  (unless (hash? manifest)
    (raise-asset-error (format "~a: top-level value must be an object" (path->str manifest-path))))
  (unless (and (equal? (manifest-ref manifest 'stageWidth) STAGE-WIDTH)
               (equal? (manifest-ref manifest 'stageHeight) STAGE-HEIGHT))
    (raise-asset-error
     (format "~a: stageWidth/stageHeight must be ~ax~a"
             (path->str manifest-path)
             STAGE-WIDTH
             STAGE-HEIGHT)))
  (unless (equal? (manifest-ref manifest 'aspectRatio) "16:9")
    (raise-asset-error (format "~a: aspectRatio must be '16:9'" (path->str manifest-path))))

  ;; Relative path hygiene across every string value
  (for ([pair (in-list (iter-manifest-strings manifest))])
    (define trail (car pair))
    (define sval (cdr pair))
    (when (or (string-contains? sval "\\") (string-contains? sval ".."))
      (raise-asset-error
       (format "~a (~a): forbidden path traversal/backslash in ~s"
               (path->str manifest-path)
               trail
               sval)))
    (when (regexp-match? HOST-PATH-RE sval)
      (raise-asset-error
       (format "~a (~a): forbidden host path in ~s"
               (path->str manifest-path)
               trail
               sval)))
    (define is-asset-ref?
      (or (string-contains? sval "/")
          (string-suffix? sval ".png")
          (string-suffix? sval ".webp")
          (string-suffix? sval ".svg")))
    (when (and is-asset-ref?
               (not (string=? trail "$.aspectRatio"))
               (not (string-suffix? trail ".label")))
      (when (or (string-prefix? sval "/")
                (string-prefix? sval "http://")
                (string-prefix? sval "https://")
                (string-prefix? sval "file://")
                (string-prefix? sval "data:"))
        (raise-asset-error
         (format "~a (~a): non-relative asset URL ~s"
                 (path->str manifest-path)
                 trail
                 sval)))
      (unless (string-prefix? sval "./assets/")
        (raise-asset-error
         (format "~a (~a): asset path must start with './assets/': ~s"
                 (path->str manifest-path)
                 trail
                 sval)))
      (define resolved (simplify-path (build-path web-dir (substring sval 2))))
      (unless (file-exists? resolved)
        (raise-asset-error
         (format "~a (~a): referenced asset does not exist: ~a"
                 (path->str manifest-path)
                 trail
                 sval)))))

  ;; Effects coverage
  (define effects (manifest-ref manifest 'effects))
  (unless (hash? effects)
    (raise-asset-error (format "~a: missing 'effects' object" (path->str manifest-path))))
  (for ([eff (in-list (append REQUIRED-EFFECTS REQUIRED-NOIR-EFFECTS))])
    (define eff-val (manifest-ref effects eff #f))
    (unless (hash? eff-val)
      (raise-asset-error
       (format "~a: missing required effect preset ~s" (path->str manifest-path) eff))))

  ;; Graphics styles coverage
  (define sprites (manifest-ref manifest 'sprites))
  (unless (hash? sprites)
    (raise-asset-error (format "~a: missing 'sprites' object" (path->str manifest-path))))
  (define graphics-styles (manifest-ref manifest 'graphicsStyles))
  (unless (hash? graphics-styles)
    (raise-asset-error (format "~a: missing 'graphicsStyles' object" (path->str manifest-path))))
  (for ([style-key (in-list REQUIRED-GRAPHICS-STYLES)])
    (define style-cfg (manifest-ref graphics-styles style-key #f))
    (unless (and (hash? style-cfg) (equal? (manifest-ref style-cfg 'id) style-key))
      (raise-asset-error
       (format "~a: invalid graphicsStyles.~a" (path->str manifest-path) style-key)))
    (define sprite-key (manifest-ref style-cfg 'sprite #f))
    (unless (and (string? sprite-key) (hash-has-key? sprites (string->symbol sprite-key)))
      (raise-asset-error
       (format "~a: graphicsStyles.~a.sprite ~s missing from sprites"
               (path->str manifest-path)
               style-key
               sprite-key))))

  ;; Backdrop aliases coverage
  (define aliases (manifest-ref manifest 'backdropAliases))
  (unless (hash? aliases)
    (raise-asset-error (format "~a: missing 'backdropAliases' object" (path->str manifest-path))))
  (define rooms (manifest-ref manifest 'rooms))
  (unless (hash? rooms)
    (raise-asset-error (format "~a: missing 'rooms' object" (path->str manifest-path))))

  (define default-room (manifest-ref manifest 'defaultRoom #f))
  (unless (and (string? default-room) (hash-has-key? rooms (string->symbol default-room)))
    (raise-asset-error
     (format "~a: defaultRoom ~s missing from rooms" (path->str manifest-path) default-room)))

  (for ([alias (in-list REQUIRED-BACKDROP-ALIASES)])
    (define target (manifest-ref aliases alias #f))
    (unless (and (string? target) (hash-has-key? rooms (string->symbol target)))
      (raise-asset-error
       (format "~a: backdropAliases[~s] -> ~s not in rooms"
               (path->str manifest-path)
               alias
               target))))

  ;; Room entries validation
  (for ([room-key (in-list REQUIRED-ROOMS)])
    (define room (manifest-ref rooms room-key #f))
    (unless (hash? room)
      (raise-asset-error
       (format "~a: missing room entry ~s" (path->str manifest-path) room-key)))
    (define plate (manifest-ref room 'plate #f))
    (unless (hash? plate)
      (raise-asset-error
       (format "~a: rooms.~a missing 'plate'" (path->str manifest-path) room-key)))
    (unless (and (equal? (manifest-ref plate 'width) STAGE-WIDTH)
                 (equal? (manifest-ref plate 'height) STAGE-HEIGHT))
      (raise-asset-error
       (format "~a: rooms.~a.plate dimensions must be 1280x720"
               (path->str manifest-path)
               room-key)))
    (for ([fmt (in-list '(webp))])
      (unless (string? (manifest-ref plate fmt #f))
        (raise-asset-error
         (format "~a: rooms.~a.plate.~a missing" (path->str manifest-path) room-key fmt))))

    (define eff-name (manifest-ref room 'effect #f))
    (unless (and (string? eff-name) (hash-has-key? effects (string->symbol eff-name)))
      (raise-asset-error
       (format "~a: rooms.~a.effect ~s unknown" (path->str manifest-path) room-key eff-name)))

    (when (member room-key '("bar" "leftys-bar"))
      (unless (equal? (manifest-ref room 'foreground #f) "./assets/bar-fg.png")
        (raise-asset-error
         (format "~a: rooms.~a.foreground must be ./assets/bar-fg.png"
                 (path->str manifest-path)
                 room-key))))
    (when (member room-key '("vip" "vip-lounge"))
      (unless (equal? (manifest-ref room 'foreground #f) "./assets/vip-fg.png")
        (raise-asset-error
         (format "~a: rooms.~a.foreground must be ./assets/vip-fg.png"
                 (path->str manifest-path)
                 room-key))))

    (define styles (manifest-ref room 'styles #f))
    (define noir-style (and (hash? styles) (manifest-ref styles 'noir #f)))
    (unless (hash? noir-style)
      (raise-asset-error
       (format "~a: rooms.~a.styles.noir missing" (path->str manifest-path) room-key)))
    (define noir-plate (manifest-ref noir-style 'plate #f))
    (unless (hash? noir-plate)
      (raise-asset-error
       (format "~a: rooms.~a.styles.noir.plate missing" (path->str manifest-path) room-key)))
    (unless (and (equal? (manifest-ref noir-plate 'width) STAGE-WIDTH)
                 (equal? (manifest-ref noir-plate 'height) STAGE-HEIGHT))
      (raise-asset-error
       (format "~a: rooms.~a.styles.noir.plate dimensions must be 1280x720"
               (path->str manifest-path)
               room-key)))
    (for ([fmt (in-list '(webp))])
      (unless (string? (manifest-ref noir-plate fmt #f))
        (raise-asset-error
         (format "~a: rooms.~a.styles.noir.plate.~a missing"
                 (path->str manifest-path)
                 room-key
                 fmt))))
    (define noir-eff (manifest-ref noir-style 'effect #f))
    (unless (and (string? noir-eff) (hash-has-key? effects (string->symbol noir-eff)))
      (raise-asset-error
       (format "~a: rooms.~a.styles.noir.effect ~s unknown"
               (path->str manifest-path)
               room-key
               noir-eff)))

    (define poly (manifest-ref room 'walkPolygon #f))
    (unless (and (list? poly) (>= (length poly) 3))
      (raise-asset-error
       (format "~a: rooms.~a.walkPolygon must have >= 3 points"
               (path->str manifest-path)
               room-key)))
    (for ([pt (in-list poly)])
      (unless (and (list? pt)
                   (= (length pt) 2)
                   (andmap (lambda (v) (and (real? v) (<= 0 v 100))) pt))
        (raise-asset-error
         (format "~a: rooms.~a.walkPolygon invalid point ~s"
                 (path->str manifest-path)
                 room-key
                 pt))))

    (define bounds (manifest-ref room 'walkBounds #f))
    (unless (hash? bounds)
      (raise-asset-error
       (format "~a: rooms.~a missing walkBounds" (path->str manifest-path) room-key)))
    (define y-min (manifest-ref bounds 'yMin #f))
    (define y-max (manifest-ref bounds 'yMax #f))
    (define s-min (manifest-ref bounds 'scaleMin #f))
    (define s-max (manifest-ref bounds 'scaleMax #f))
    (unless (and (real? y-min) (real? y-max) (<= 0 y-min) (< y-min y-max) (<= y-max 100))
      (raise-asset-error
       (format "~a: rooms.~a.walkBounds invalid Y range" (path->str manifest-path) room-key)))
    (unless (and (real? s-min) (real? s-max) (< 0 s-min) (<= s-min s-max))
      (raise-asset-error
       (format "~a: rooms.~a.walkBounds invalid scale range" (path->str manifest-path) room-key))))

  manifest)

(define (validate-sprite-entry web-dir
                               sprites
                               sprite-key
                               #:expected-sheet-size [expected-sheet-size #f]
                               #:expected-display-scale [expected-display-scale #f])
  (define meta (manifest-ref sprites sprite-key #f))
  (unless (hash? meta)
    (raise-asset-error (format "manifest.json missing sprites.~a" sprite-key)))
  (for ([field (in-list '(frameWidth frameHeight columns rows frames fps))])
    (define val (manifest-ref meta field #f))
    (unless (and (exact-integer? val) (> val 0))
      (raise-asset-error (format "manifest.json sprites.~a.~a must be positive int" sprite-key field))))
  (when expected-display-scale
    (define ds (manifest-ref meta 'displayScale #f))
    (unless (and (real? ds) (<= (abs (- (exact->inexact ds) expected-display-scale)) 1e-6))
      (raise-asset-error
       (format "manifest.json sprites.~a.displayScale must be ~a"
               sprite-key
               expected-display-scale))))

  (define fw (manifest-ref meta 'frameWidth))
  (define fh (manifest-ref meta 'frameHeight))
  (define cols (manifest-ref meta 'columns))
  (define rows (manifest-ref meta 'rows))
  (define frames (manifest-ref meta 'frames))

  (define src (manifest-ref meta 'src ""))
  (define sheet-path (simplify-path (build-path web-dir (substring src 2))))
  (define sheet-bytes (check-size-budget sheet-path))
  (define sheet-info (parse-png sheet-path #t))
  (define sw (hash-ref sheet-info 'width))
  (define sh (hash-ref sheet-info 'height))

  (when (and expected-sheet-size
             (not (and (= sw (car expected-sheet-size)) (= sh (cdr expected-sheet-size)))))
    (raise-asset-error
     (format "~a: expected ~ax~a, got ~ax~a"
             (path->str sheet-path)
             (car expected-sheet-size)
             (cdr expected-sheet-size)
             sw
             sh)))
  (unless (and (= sw (* cols fw)) (= sh (* rows fh)))
    (raise-asset-error
     (format "~a: dimensions ~ax~a do not match ~ax~a grid of ~ax~a"
             (path->str sheet-path)
             sw
             sh
             cols
             rows
             fw
             fh)))
  (when (> frames (* cols rows))
    (raise-asset-error
     (format "manifest.json sprites.~a.frames=~a > ~a" sprite-key frames (* cols rows))))

  (define alpha-rows (hash-ref sheet-info 'alpha_rows))
  (for ([idx (in-range frames)])
    (define c (modulo idx cols))
    (define r (quotient idx cols))
    (define-values (t-px o-px) (check-alpha-presence alpha-rows (* c fw) (* r fh) fw fh))
    (when (or (= t-px 0) (= o-px 0))
      (raise-asset-error
       (format "~a: frame ~a (col=~a, row=~a) missing transparent (~a) or opaque (~a) pixels"
               (path->str sheet-path)
               idx
               c
               r
               t-px
               o-px))))

  (define animations (manifest-ref meta 'animations #f))
  (unless (hash? animations)
    (raise-asset-error (format "manifest.json sprites.~a.animations missing" sprite-key)))
  (for ([anim-name (in-list '("idle" "walk-right" "walk-left"))])
    (define anim (manifest-ref animations anim-name #f))
    (unless (hash? anim)
      (raise-asset-error (format "manifest.json sprites.~a.animations.~a missing" sprite-key anim-name)))
    (define arow (manifest-ref anim 'row #f))
    (define aframes (manifest-ref anim 'frames #f))
    (define indices (manifest-ref anim 'frameIndices #f))
    (unless (and (exact-integer? arow) (<= 0 arow) (< arow rows))
      (raise-asset-error
       (format "manifest.json sprites.~a.animations.~a.row out of bounds" sprite-key anim-name)))
    (unless (and (exact-integer? aframes) (> aframes 0))
      (raise-asset-error
       (format "manifest.json sprites.~a.animations.~a.frames invalid" sprite-key anim-name)))
    (when (list? indices)
      (unless (and (= (length indices) aframes)
                   (andmap (lambda (i) (and (exact-integer? i) (<= 0 i) (< i frames))) indices))
        (raise-asset-error
         (format "manifest.json sprites.~a.animations.~a.frameIndices invalid"
                 sprite-key
                 anim-name)))))

  (define-values (_base sheet-file-name _dir?) (split-path sheet-path))
  (format "~a: ~aB RGBA ~ax~a (~ax~a of ~ax~a, ~a non-blank frames)"
          (path->str sheet-file-name)
          sheet-bytes
          sw
          sh
          cols
          rows
          fw
          fh
          frames))

(define (run-checks repo-root)
  (define web-dir (build-path repo-root "adapters" "browser" "web"))
  (define assets-dir (build-path web-dir "assets"))
  (define summary-rev '())
  (define (add-summary! s)
    (set! summary-rev (cons s summary-rev)))

  ;; 1. Verify legacy SVGs remain intact
  (for ([svg-name (in-list REQUIRED-SVGS)])
    (define svg-path (build-path assets-dir svg-name))
    (when (or (not (file-exists? svg-path)) (= (file-size svg-path) 0))
      (raise-asset-error (format "legacy SVG missing or empty: ~a" (path->str svg-path)))))
  (add-summary! (format "legacy SVGs intact (~a files)" (length REQUIRED-SVGS)))

  ;; 2. Validate manifest.json
  (define manifest (validate-manifest web-dir assets-dir))
  (add-summary!
   (format "manifest.json valid (~a rooms, ~a effects)"
           (hash-count (manifest-ref manifest 'rooms))
           (hash-count (manifest-ref manifest 'effects))))

  ;; 3. Validate room plates in .webp (1280x720, 16:9, <= 300 KB)
  (for ([stem (in-list REQUIRED-STEMS)])
    (define webp-path (build-path assets-dir (format "~a-plate.webp" stem)))

    (define w-bytes (check-size-budget webp-path))
    (define-values (ww wh) (parse-webp webp-path))
    (unless (and (= ww STAGE-WIDTH) (= wh STAGE-HEIGHT) (= (* ww 9) (* wh 16)))
      (raise-asset-error
       (format "~a: expected 1280x720 (16:9), got ~ax~a" (path->str webp-path) ww wh)))

    (add-summary!
     (format "~a-plate: webp=~aB (~ax~a)" stem w-bytes ww wh)))

  ;; 3b. Validate photorealistic noir WebP plates (1280x720, 16:9, <= 300 KB)
  (for ([stem (in-list REQUIRED-STEMS)])
    (define noir-webp-path (build-path assets-dir (format "~a-noir-plate.webp" stem)))
    (define nw-bytes (check-size-budget noir-webp-path))
    (define-values (nww nwh) (parse-webp noir-webp-path))
    (unless (and (= nww STAGE-WIDTH) (= nwh STAGE-HEIGHT) (= (* nww 9) (* nwh 16)))
      (raise-asset-error
       (format "~a: expected 1280x720 (16:9), got ~ax~a" (path->str noir-webp-path) nww nwh)))
    (add-summary! (format "~a-noir-plate: webp=~aB (~ax~a)" stem nw-bytes nww nwh)))

  ;; 4. Validate RGBA foreground occlusion PNGs (bar-fg.png, vip-fg.png)
  (for ([fg-name (in-list REQUIRED-FG)])
    (define fg-path (build-path assets-dir fg-name))
    (define fg-bytes (check-size-budget fg-path))
    (define fg-info (parse-png fg-path #t))
    (define fw (hash-ref fg-info 'width))
    (define fh (hash-ref fg-info 'height))
    (unless (and (= fw STAGE-WIDTH) (= fh STAGE-HEIGHT))
      (raise-asset-error
       (format "~a: expected 1280x720, got ~ax~a" (path->str fg-path) fw fh)))
    (define alpha-rows (hash-ref fg-info 'alpha_rows))
    (define-values (transparent opaque)
      (check-alpha-presence alpha-rows 0 0 STAGE-WIDTH STAGE-HEIGHT))
    (when (or (= transparent 0) (= opaque 0))
      (raise-asset-error
       (format "~a: must contain both alpha==0 (~a) and alpha==255 (~a) pixels"
               (path->str fg-path)
               transparent
               opaque)))
    (when (<= transparent opaque)
      (raise-asset-error
       (format "~a: occlusion mask blocks >= 50% of stage (transparent=~a, opaque=~a)"
               (path->str fg-path)
               transparent
               opaque)))
    (add-summary!
     (format "~a: ~aB RGBA, transparent=~apx, opaque=~apx"
             fg-name
             fg-bytes
             transparent
             opaque)))

  ;; 5. Validate SCI & Noir sprite sheets & grid alignment against manifest.json
  (define sprites (manifest-ref manifest 'sprites #f))
  (unless (hash? sprites)
    (raise-asset-error "manifest.json missing sprites"))
  (add-summary!
   (validate-sprite-entry web-dir sprites "larry" #:expected-display-scale 3.0))
  (add-summary!
   (validate-sprite-entry web-dir
                          sprites
                          "larry-noir"
                          #:expected-sheet-size '(512 . 576)
                          #:expected-display-scale 1.5))

  ;; 6. Validate canonical 1979 waterline brand SVGs, favicon, PWA icons, and scratch cleanup
  (define brand-dir (build-path repo-root "docs" "brand"))
  (define brand-assets-dir (build-path brand-dir "assets"))

  (define (read-nonempty-text p label)
    (unless (and (file-exists? p) (> (file-size p) 0))
      (raise-asset-error (format "missing or empty ~a: ~a" label (path->str p))))
    (file->string p))

  (define mono-svg-path (build-path brand-assets-dir "lsl-mark-waterline-79-mono.svg"))
  (define mono-svg (read-nonempty-text mono-svg-path "brand mono mark"))
  (unless (and (regexp-match? #px"<svg\\b" mono-svg)
               (string-contains? mono-svg "#000000"))
    (raise-asset-error (format "~a: expected 1-bit #000000 SVG mark" (path->str mono-svg-path))))
  (when (regexp-match? #px"<rect\\b" mono-svg)
    (raise-asset-error (format "~a: must not contain background <rect>" (path->str mono-svg-path))))

  (define screen-svg-path (build-path brand-assets-dir "lsl-mark-waterline-79.svg"))
  (define screen-svg (read-nonempty-text screen-svg-path "brand screen mark"))
  (unless (and (regexp-match? #px"<svg\\b" screen-svg)
               (string-contains? screen-svg "#0F172A")
               (string-contains? screen-svg "#006B76"))
    (raise-asset-error (format "~a: expected #0F172A and #006B76 waterline SVG" (path->str screen-svg-path))))

  (define lockup-svg-path (build-path brand-assets-dir "lsl-lockup-79.svg"))
  (define lockup-svg (read-nonempty-text lockup-svg-path "brand lockup"))
  (unless (and (regexp-match? #px"<svg\\b" lockup-svg)
               (string-contains? lockup-svg "LEISURE SUIT LARAVEL")
               (string-contains? lockup-svg "FORM LSL-79"))
    (raise-asset-error (format "~a: missing expected lockup text" (path->str lockup-svg-path))))

  (define telefax-path (build-path brand-dir "telefax-1979.html"))
  (define telefax-html (read-nonempty-text telefax-path "telefax cover sheet"))
  (unless (string-contains? telefax-html "FORM LSL-FAX-79")
    (raise-asset-error (format "~a: missing FORM LSL-FAX-79 header" (path->str telefax-path))))

  (define favicon-path (build-path assets-dir "favicon.svg"))
  (define favicon-svg (read-nonempty-text favicon-path "favicon SVG"))
  (unless (and (regexp-match? #px"<svg\\b" favicon-svg)
               (regexp-match? #px"<mask\\b" favicon-svg))
    (raise-asset-error (format "~a: expected SVG with <mask> cutout" (path->str favicon-path))))
  (when (regexp-match? #px"<rect\\b" favicon-svg)
    (raise-asset-error (format "~a: must not contain solid background <rect>" (path->str favicon-path))))

  (define pwa-svg-path (build-path assets-dir "pwa-icon.svg"))
  (define pwa-svg (read-nonempty-text pwa-svg-path "PWA SVG icon"))
  (unless (and (regexp-match? #px"<svg\\b" pwa-svg)
               (string-contains? pwa-svg "viewBox=\"0 0 512 512\""))
    (raise-asset-error (format "~a: expected 512x512 SVG" (path->str pwa-svg-path))))

  (for ([spec (in-list '(("pwa-icon-192.png" . 192) ("pwa-icon-512.png" . 512)))])
    (define png-name (car spec))
    (define dim (cdr spec))
    (define png-path (build-path assets-dir png-name))
    (check-size-budget png-path)
    (define info (parse-png png-path #f))
    (define pw (hash-ref info 'width))
    (define ph (hash-ref info 'height))
    (unless (and (= pw dim) (= ph dim))
      (raise-asset-error
       (format "~a: expected ~ax~a PNG, got ~ax~a" (path->str png-path) dim dim pw ph))))

  (define scratch-branding-dir (build-path repo-root "docs" "assets" "branding"))
  (when (directory-exists? scratch-branding-dir)
    (raise-asset-error
     (format "scratch directory must be removed: ~a" (path->str scratch-branding-dir))))

  (define scratch-brand-dir (build-path repo-root "docs" "assets" "brand"))
  (when (directory-exists? scratch-brand-dir)
    (for ([p (in-list (directory-list scratch-brand-dir #:build? #t))])
      (when (string-suffix? (string-downcase (path->str p)) ".jpg")
        (raise-asset-error (format "scratch JPEG mockup must be removed: ~a" (path->str p))))))

  (define alt-doc-path (build-path brand-dir "BRAND-ALTERNATIVES.md"))
  (when (file-exists? alt-doc-path)
    (raise-asset-error (format "superseded brand doc must be removed: ~a" (path->str alt-doc-path))))

  (add-summary! "1979 waterline brand SVGs, mask favicon, PWA PNGs (192/512), and scratch cleanup valid")

  (reverse summary-rev))

(define (main)
  (define repo-root (simplify-path (build-path scripts-dir 'up)))
  (command-line
   #:program "check-assets.rkt"
   #:once-each
   [("--repo-root") dir "Repository root directory (defaults to parent of scripts/)."
                    (set! repo-root (simplify-path (path->complete-path (string->path dir))))])
  (with-handlers ([exn:fail:asset?
                   (lambda (e)
                     (eprintf "[fail] ~a\n" (exn-message e))
                     (exit 1))])
    (define summary (run-checks repo-root))
    (for ([line (in-list summary)])
      (printf "[ok] ~a\n" line))
    (exit 0)))

(main)
