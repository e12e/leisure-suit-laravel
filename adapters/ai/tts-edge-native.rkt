#lang racket/base

;; Pure Racket Microsoft Edge Neural TTS client over TLS WebSocket (RFC 6455).
;;
;; Uses Racket's built-in openssl, racket/tcp, file/sha1, net/base64, and a
;; self-contained RFC 6234 SHA-256 implementation for Sec-MS-GEC token framing.
;; Exposes pure helpers and injectable host/port/TLS parameters so unit tests
;; run offline against a local loopback TCP mock WebSocket server.

(require file/sha1
         net/base64
         openssl
         racket/bytes
         racket/date
         racket/file
         racket/list
         racket/port
         racket/random
         racket/string
         racket/tcp
         "tts-types.rkt")

(provide
 (struct-out ws-frame)
 default-edge-native-host
 default-edge-native-port
 default-edge-native-tls?
 default-edge-native-path
 default-edge-native-voice
 default-edge-native-output-format
 default-edge-native-max-chunk-chars
 edge-trusted-client-token
 edge-sec-ms-gec-version
 sha256-bytes
 sha256-hex
 compute-sec-ms-gec
 compute-ws-accept-key
 format-edge-timestamp
 ws-opcode-continuation
 ws-opcode-text
 ws-opcode-binary
 ws-opcode-close
 ws-opcode-ping
 ws-opcode-pong
 ws-encode-frame
 ws-read-frame
 ws-decode-frame
 xml-escape-text
 valid-edge-native-voice?
 build-edge-speech-config-message
 build-edge-ssml
 build-edge-ssml-message
 parse-edge-text-headers
 parse-edge-binary-message
 split-tts-paragraphs
 edge-native-synthesize)

;; ---------------------------------------------------------------------------
;; Constants & Defaults
;; ---------------------------------------------------------------------------

(define default-edge-native-host-val "speech.platform.bing.com")
(define default-edge-native-port-val 443)
(define default-edge-native-path "/consumer/speech/synthesize/readaloud/edge/v1")
(define default-edge-native-voice "en-GB-SoniaNeural")
(define default-edge-native-output-format "audio-24khz-48kbitrate-mono-mp3")
(define default-edge-native-max-chunk-chars 1500)

;; Public Edge ReadAloud client identifier used by the browser Read Aloud service.
(define edge-trusted-client-token "6A5AA1D4EAFF4E9FB37E23D68491D6F4")
(define edge-sec-ms-gec-version "1-143.0.3650.75")
(define ws-guid "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
(define windows-epoch-offset-secs 11644473600)

(define ws-opcode-continuation 0)
(define ws-opcode-text 1)
(define ws-opcode-binary 2)
(define ws-opcode-close 8)
(define ws-opcode-ping 9)
(define ws-opcode-pong 10)

(define max-http-header-bytes 16384)
(define max-ws-frame-bytes (* 4 1024 1024))
(define default-max-audio-bytes (* 10 1024 1024))

(struct ws-frame (fin? opcode masked? payload) #:transparent)

(define (non-empty-env name)
  (define raw (getenv name))
  (and (string? raw)
       (let ([trimmed (string-trim raw)])
         (and (not (string=? trimmed "")) trimmed))))

(define (default-edge-native-host)
  (or (non-empty-env "LSL_EDGE_NATIVE_HOST") default-edge-native-host-val))

(define (default-edge-native-port)
  (define raw (non-empty-env "LSL_EDGE_NATIVE_PORT"))
  (define parsed (and raw (string->number raw)))
  (if (and parsed (exact-integer? parsed) (<= 1 parsed 65535))
      parsed
      default-edge-native-port-val))

(define (default-edge-native-tls?)
  (define raw (non-empty-env "LSL_EDGE_NATIVE_TLS"))
  (if raw
      (not (member (string-downcase raw) '("0" "false" "no" "off")))
      #t))

;; ---------------------------------------------------------------------------
;; Pure RFC 6234 SHA-256 (Zero External Dependencies)
;; ---------------------------------------------------------------------------

(define MASK32 #xffffffff)

(define (u32 x)
  (bitwise-and x MASK32))

(define (rotr32 x n)
  (define v (u32 x))
  (u32 (bitwise-ior (arithmetic-shift v (- n))
                    (arithmetic-shift v (- 32 n)))))

(define SHA256-K
  (vector-immutable
   #x428a2f98 #x71374491 #xb5c0fbcf #xe9b5dba5 #x3956c25b #x59f111f1 #x923f82a4 #xab1c5ed5
   #xd807aa98 #x12835b01 #x243185be #x550c7dc3 #x72be5d74 #x80deb1fe #x9bdc06a7 #xc19bf174
   #xe49b69c1 #xefbe4786 #x0fc19dc6 #x240ca1cc #x2de92c6f #x4a7484aa #x5cb0a9dc #x76f988da
   #x983e5152 #xa831c66d #xb00327c8 #xbf597fc7 #xc6e00bf3 #xd5a79147 #x06ca6351 #x14292967
   #x27b70a85 #x2e1b2138 #x4d2c6dfc #x53380d13 #x650a7354 #x766a0abb #x81c2c92e #x92722c85
   #xa2bfe8a1 #xa81a664b #xc24b8b70 #xc76c51a3 #xd192e819 #xd6990624 #xf40e3585 #x106aa070
   #x19a4c116 #x1e376c08 #x2748774c #x34b0bcb5 #x391c0cb3 #x4ed8aa4a #x5b9cca4f #x682e6ff3
   #x748f82ee #x78a5636f #x84c87814 #x8cc70208 #x90befffa #xa4506ceb #xbef9a3f7 #xc67178f2))

(define (sha256-bytes input)
  (define msg (if (bytes? input) input (string->bytes/utf-8 input)))
  (define msg-len (bytes-length msg))
  (define bit-len (* msg-len 8))
  (define rem (modulo (+ msg-len 1) 64))
  (define pad-zeros (if (<= rem 56) (- 56 rem) (- 120 rem)))
  (define padded-len (+ msg-len 1 pad-zeros 8))
  (define padded (make-bytes padded-len 0))
  (bytes-copy! padded 0 msg)
  (bytes-set! padded msg-len #x80)
  (for ([i (in-range 8)])
    (bytes-set! padded
                (- padded-len 1 i)
                (bitwise-and (arithmetic-shift bit-len (* -8 i)) #xff)))

  (define h0 #x6a09e667)
  (define h1 #xbb67ae85)
  (define h2 #x3c6ef372)
  (define h3 #xa54ff53a)
  (define h4 #x510e527f)
  (define h5 #x9b05688c)
  (define h6 #x1f83d9ab)
  (define h7 #x5be0cd19)
  (define w (make-vector 64 0))

  (for ([offset (in-range 0 padded-len 64)])
    (for ([i (in-range 16)])
      (define base (+ offset (* i 4)))
      (vector-set!
       w
       i
       (bitwise-ior (arithmetic-shift (bytes-ref padded base) 24)
                    (arithmetic-shift (bytes-ref padded (+ base 1)) 16)
                    (arithmetic-shift (bytes-ref padded (+ base 2)) 8)
                    (bytes-ref padded (+ base 3)))))
    (for ([i (in-range 16 64)])
      (define w15 (vector-ref w (- i 15)))
      (define w2 (vector-ref w (- i 2)))
      (define s0 (bitwise-xor (rotr32 w15 7) (rotr32 w15 18) (arithmetic-shift w15 -3)))
      (define s1 (bitwise-xor (rotr32 w2 17) (rotr32 w2 19) (arithmetic-shift w2 -10)))
      (vector-set! w i (u32 (+ (vector-ref w (- i 16)) s0 (vector-ref w (- i 7)) s1))))

    (define a h0)
    (define b h1)
    (define c h2)
    (define d h3)
    (define e h4)
    (define f h5)
    (define g h6)
    (define h h7)

    (for ([i (in-range 64)])
      (define S1 (bitwise-xor (rotr32 e 6) (rotr32 e 11) (rotr32 e 25)))
      (define ch (bitwise-xor (bitwise-and e f) (bitwise-and (u32 (bitwise-not e)) g)))
      (define temp1 (u32 (+ h S1 ch (vector-ref SHA256-K i) (vector-ref w i))))
      (define S0 (bitwise-xor (rotr32 a 2) (rotr32 a 13) (rotr32 a 22)))
      (define maj (bitwise-xor (bitwise-and a b) (bitwise-and a c) (bitwise-and b c)))
      (define temp2 (u32 (+ S0 maj)))
      (set! h g)
      (set! g f)
      (set! f e)
      (set! e (u32 (+ d temp1)))
      (set! d c)
      (set! c b)
      (set! b a)
      (set! a (u32 (+ temp1 temp2))))

    (set! h0 (u32 (+ h0 a)))
    (set! h1 (u32 (+ h1 b)))
    (set! h2 (u32 (+ h2 c)))
    (set! h3 (u32 (+ h3 d)))
    (set! h4 (u32 (+ h4 e)))
    (set! h5 (u32 (+ h5 f)))
    (set! h6 (u32 (+ h6 g)))
    (set! h7 (u32 (+ h7 h))))

  (define out (make-bytes 32 0))
  (for ([val (in-list (list h0 h1 h2 h3 h4 h5 h6 h7))]
        [idx (in-naturals)])
    (define base (* idx 4))
    (bytes-set! out base (bitwise-and (arithmetic-shift val -24) #xff))
    (bytes-set! out (+ base 1) (bitwise-and (arithmetic-shift val -16) #xff))
    (bytes-set! out (+ base 2) (bitwise-and (arithmetic-shift val -8) #xff))
    (bytes-set! out (+ base 3) (bitwise-and val #xff)))
  out)

(define (sha256-hex input)
  (bytes->hex-string (sha256-bytes input)))

;; ---------------------------------------------------------------------------
;; Edge Auth Token (Sec-MS-GEC) & Timestamp Helpers
;; ---------------------------------------------------------------------------

(define (compute-sec-ms-gec [unix-secs (current-seconds)]
                            [token edge-trusted-client-token])
  (define secs-int (inexact->exact (floor unix-secs)))
  (define win-secs (+ secs-int windows-epoch-offset-secs))
  (define rounded-secs (- win-secs (modulo win-secs 300)))
  (define ticks (* rounded-secs 10000000))
  (string-upcase (sha256-hex (format "~a~a" ticks token))))

(define (compute-ws-accept-key client-key)
  (define digest (sha1-bytes (open-input-bytes (string->bytes/utf-8 (string-append client-key ws-guid)))))
  (bytes->string/utf-8 (base64-encode digest #"")))

(define (two-digit n)
  (if (< n 10)
      (format "0~a" n)
      (number->string n)))

(define weekday-names #("Sun" "Mon" "Tue" "Wed" "Thu" "Fri" "Sat"))
(define month-names #("" "Jan" "Feb" "Mar" "Apr" "May" "Jun" "Jul" "Aug" "Sep" "Oct" "Nov" "Dec"))

(define (format-edge-timestamp [unix-secs (current-seconds)])
  (define d (seconds->date (inexact->exact (floor unix-secs)) #f))
  (format "~a ~a ~a ~a ~a:~a:~a GMT+0000 (Coordinated Universal Time)"
          (vector-ref weekday-names (date-week-day d))
          (vector-ref month-names (date-month d))
          (two-digit (date-day d))
          (date-year d)
          (two-digit (date-hour d))
          (two-digit (date-minute d))
          (two-digit (date-second d))))

(define (random-hex-id [num-bytes 16])
  (bytes->hex-string (crypto-random-bytes num-bytes)))

;; ---------------------------------------------------------------------------
;; RFC 6455 WebSocket Frame Encode / Decode
;; ---------------------------------------------------------------------------

(define (apply-ws-mask payload mask-key)
  (define len (bytes-length payload))
  (define out (make-bytes len))
  (for ([i (in-range len)])
    (bytes-set! out
                i
                (bitwise-xor (bytes-ref payload i)
                             (bytes-ref mask-key (bitwise-and i 3)))))
  out)

(define (ws-encode-frame opcode payload
                         #:fin? [fin? #t]
                         #:masked? [masked? #t]
                         #:mask-key [mask-key #f])
  (define payload-bs
    (cond
      [(bytes? payload) payload]
      [(string? payload) (string->bytes/utf-8 payload)]
      [else (raise-argument-error 'ws-encode-frame "(or/c bytes? string?)" payload)]))
  (define len (bytes-length payload-bs))
  (define b0 (bitwise-ior (if fin? #x80 0) (bitwise-and opcode #x0f)))
  (define mask-bit (if masked? #x80 0))
  (define out (open-output-bytes))
  (write-byte b0 out)
  (cond
    [(<= len 125)
     (write-byte (bitwise-ior mask-bit len) out)]
    [(<= len 65535)
     (write-byte (bitwise-ior mask-bit 126) out)
     (write-byte (bitwise-and (arithmetic-shift len -8) #xff) out)
     (write-byte (bitwise-and len #xff) out)]
    [else
     (write-byte (bitwise-ior mask-bit 127) out)
     (for ([shift (in-list '(-56 -48 -40 -32 -24 -16 -8 0))])
       (write-byte (bitwise-and (arithmetic-shift len shift) #xff) out))])
  (if masked?
      (let ([mk (or mask-key (crypto-random-bytes 4))])
        (unless (and (bytes? mk) (= (bytes-length mk) 4))
          (raise-argument-error 'ws-encode-frame "4-byte mask-key" mk))
        (write-bytes mk out)
        (write-bytes (apply-ws-mask payload-bs mk) out))
      (write-bytes payload-bs out))
  (get-output-bytes out))

(define (read-exact-bytes n in)
  (if (= n 0)
      #""
      (let ([buf (make-bytes n)])
        (let loop ([got 0])
          (cond
            [(= got n) buf]
            [else
             (define k (read-bytes! buf in got n))
             (cond
               [(eof-object? k)
                (if (= got 0)
                    eof
                    (error 'ws-read-frame "Unexpected EOF inside WebSocket frame"))]
               [else (loop (+ got k))])])))))

(define (ws-read-frame in #:max-payload-bytes [max-payload-bytes max-ws-frame-bytes])
  (define hdr (read-exact-bytes 2 in))
  (cond
    [(eof-object? hdr) eof]
    [else
     (define b0 (bytes-ref hdr 0))
     (define b1 (bytes-ref hdr 1))
     (define fin? (not (zero? (bitwise-and b0 #x80))))
     (define opcode (bitwise-and b0 #x0f))
     (define masked? (not (zero? (bitwise-and b1 #x80))))
     (define len7 (bitwise-and b1 #x7f))
     (define payload-len
       (cond
         [(< len7 126) len7]
         [(= len7 126)
          (define ext (read-exact-bytes 2 in))
          (when (eof-object? ext)
            (error 'ws-read-frame "Unexpected EOF reading 16-bit frame length"))
          (bitwise-ior (arithmetic-shift (bytes-ref ext 0) 8)
                       (bytes-ref ext 1))]
         [else
          (define ext (read-exact-bytes 8 in))
          (when (eof-object? ext)
            (error 'ws-read-frame "Unexpected EOF reading 64-bit frame length"))
          (for/fold ([acc 0]) ([i (in-range 8)])
            (bitwise-ior (arithmetic-shift acc 8) (bytes-ref ext i)))]))
     (when (> payload-len max-payload-bytes)
       (error 'ws-read-frame
              "WebSocket frame payload (~a bytes) exceeds limit (~a bytes)"
              payload-len
              max-payload-bytes))
     (define mask-key
       (and masked?
            (let ([mk (read-exact-bytes 4 in)])
              (when (eof-object? mk)
                (error 'ws-read-frame "Unexpected EOF reading frame mask key"))
              mk)))
     (define raw-payload (read-exact-bytes payload-len in))
     (when (eof-object? raw-payload)
       (error 'ws-read-frame "Unexpected EOF reading frame payload"))
     (define payload (if masked? (apply-ws-mask raw-payload mask-key) raw-payload))
     (ws-frame fin? opcode masked? payload)]))

(define (ws-decode-frame bs #:max-payload-bytes [max-payload-bytes max-ws-frame-bytes])
  (ws-read-frame (open-input-bytes bs) #:max-payload-bytes max-payload-bytes))

;; ---------------------------------------------------------------------------
;; SSML Builder, Input Validation & Paragraph Splitting
;; ---------------------------------------------------------------------------

(define (contains-nul? s)
  (for/or ([c (in-string s)])
    (char=? c #\nul)))

(define (valid-edge-native-voice? v)
  (and (string? v)
       (not (contains-nul? v))
       (not (string-contains? v "\r"))
       (not (string-contains? v "\n"))
       (let ([trimmed (string-trim v)])
         (and (not (string=? trimmed ""))
              (<= (string-length trimmed) 128)
              (regexp-match? #px"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$" trimmed)))))

(define (valid-edge-path? p)
  (and p
       (let ([s (if (path? p) (path->string p) p)])
         (and (string? s)
              (let ([trimmed (string-trim s)])
                (and (not (string=? trimmed ""))
                     (not (contains-nul? trimmed))
                     (not (string-contains? trimmed "\r"))
                     (not (string-contains? trimmed "\n"))
                     (not (char=? (string-ref trimmed 0) #\-))))))))

(define (valid-rate-multiplier? rate)
  (and (rational? rate)
       (<= 0.5 rate 2.0)))

(define (xml-escape-text text)
  (unless (string? text)
    (raise-argument-error 'xml-escape-text "string?" text))
  (when (contains-nul? text)
    (raise-user-error 'xml-escape-text "TTS text must not contain NUL bytes."))
  (define out (open-output-string))
  (for ([c (in-string text)])
    (define code (char->integer c))
    (cond
      [(char=? c #\&) (write-string "&amp;" out)]
      [(char=? c #\<) (write-string "&lt;" out)]
      [(char=? c #\>) (write-string "&gt;" out)]
      [(char=? c #\") (write-string "&quot;" out)]
      [(char=? c #\') (write-string "&apos;" out)]
      ;; Preserve tab, LF, CR; replace other ASCII C0 control characters with space.
      [(or (= code #x09) (= code #x0A) (= code #x0D) (>= code #x20))
       (write-char c out)]
      [else (write-char #\space out)]))
  (get-output-string out))

(define (voice->xml-lang voice)
  (define m (regexp-match #px"^([A-Za-z]{2,3}-[A-Za-z]{2,4})-" voice))
  (if m (cadr m) "en-US"))

(define (rate->edge-percent rate)
  (cond
    [(not rate) "+0%"]
    [(valid-rate-multiplier? rate)
     (define pct (inexact->exact (round (* 100 (- rate 1.0)))))
     (if (>= pct 0) (format "+~a%" pct) (format "~a%" pct))]
    [else
     (raise-user-error 'build-edge-ssml
                       "Invalid TTS rate multiplier (expected 0.5..2.0): ~s"
                       rate)]))

(define (build-edge-ssml text
                         #:voice [voice default-edge-native-voice]
                         #:rate [rate #f]
                         #:pitch [pitch "+0Hz"]
                         #:volume [volume "+0%"])
  (define text-str (if (string? text) text (format "~a" text)))
  (when (contains-nul? text-str)
    (raise-user-error 'build-edge-ssml "TTS text must not contain NUL bytes."))
  (define trimmed-text (string-trim text-str))
  (when (string=? trimmed-text "")
    (raise-user-error 'build-edge-ssml "TTS text is empty."))
  (define voice-str (if voice (string-trim (if (path? voice) (path->string voice) voice)) default-edge-native-voice))
  (unless (valid-edge-native-voice? voice-str)
    (raise-user-error 'build-edge-ssml "Invalid edge-native voice: ~s" voice))
  (unless (and (string? pitch) (regexp-match? #px"^[+-][0-9]{1,3}(?:Hz|%)$" pitch))
    (raise-user-error 'build-edge-ssml "Invalid edge-native pitch: ~s" pitch))
  (unless (and (string? volume) (regexp-match? #px"^[+-][0-9]{1,3}%$" volume))
    (raise-user-error 'build-edge-ssml "Invalid edge-native volume: ~s" volume))
  (define rate-str (rate->edge-percent rate))
  (define xml-lang (voice->xml-lang voice-str))
  (define escaped (xml-escape-text trimmed-text))
  (string-append
   "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='"
   xml-lang
   "'><voice name='"
   voice-str
   "'><prosody pitch='"
   pitch
   "' rate='"
   rate-str
   "' volume='"
   volume
   "'>"
   escaped
   "</prosody></voice></speak>"))

(define (build-edge-speech-config-message
         #:output-format [output-format default-edge-native-output-format]
         #:timestamp [timestamp (format-edge-timestamp)])
  (string-append
   "X-Timestamp:" timestamp "\r\n"
   "Content-Type:application/json; charset=utf-8\r\n"
   "Path:speech.config\r\n\r\n"
   "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":"
   "{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"},"
   "\"outputFormat\":\"" output-format "\"}}}}"))

(define (build-edge-ssml-message ssml
                                 #:request-id [request-id (random-hex-id 16)]
                                 #:timestamp [timestamp (format-edge-timestamp)])
  (string-append
   "X-RequestId:" request-id "\r\n"
   "Content-Type:application/ssml+xml\r\n"
   "X-Timestamp:" timestamp "\r\n"
   "Path:ssml\r\n\r\n"
   ssml))

;; Split long text into paragraphs and sentence/word-bounded chunks.
(define (split-long-piece piece max-chars)
  (define trimmed (string-trim piece))
  (cond
    [(string=? trimmed "") '()]
    [(<= (string-length trimmed) max-chars) (list trimmed)]
    [else
     (define words (regexp-split #px"\\s+" trimmed))
     (let loop ([ws words] [cur ""] [acc '()])
       (cond
         [(null? ws)
          (reverse (if (string=? cur "") acc (cons cur acc)))]
         [else
          (define w (car ws))
          (define candidate (if (string=? cur "") w (string-append cur " " w)))
          (cond
            [(<= (string-length candidate) max-chars)
             (loop (cdr ws) candidate acc)]
            [(not (string=? cur ""))
             (loop ws "" (cons cur acc))]
            [else
             ;; Single token exceeds max-chars: hard-split at max-chars.
             (define head (substring w 0 max-chars))
             (define tail (substring w max-chars))
             (loop (cons tail (cdr ws)) "" (cons head acc))])]))]))

(define (split-paragraph-sentences para max-chars)
  (define trimmed (string-trim para))
  (cond
    [(string=? trimmed "") '()]
    [(<= (string-length trimmed) max-chars) (list trimmed)]
    [else
     ;; Split after sentence-ending punctuation followed by whitespace.
     (define sentences (regexp-split #px"(?<=[.!?])\\s+" trimmed))
     (let loop ([ss sentences] [cur ""] [acc '()])
       (cond
         [(null? ss)
          (reverse (if (string=? cur "") acc (cons cur acc)))]
         [else
          (define s (string-trim (car ss)))
          (cond
            [(string=? s "") (loop (cdr ss) cur acc)]
            [(> (string-length s) max-chars)
             (define flushed (if (string=? cur "") acc (cons cur acc)))
             (define sub-chunks (split-long-piece s max-chars))
             (loop (cdr ss) "" (append (reverse sub-chunks) flushed))]
            [else
             (define candidate (if (string=? cur "") s (string-append cur " " s)))
             (if (<= (string-length candidate) max-chars)
                 (loop (cdr ss) candidate acc)
                 (loop (cdr ss) s (cons cur acc)))])]))]))

(define (split-tts-paragraphs text #:max-chars [max-chars default-edge-native-max-chunk-chars])
  (unless (and (exact-positive-integer? max-chars) (>= max-chars 1))
    (raise-argument-error 'split-tts-paragraphs "exact-positive-integer?" max-chars))
  (define text-str (if (string? text) text (format "~a" text)))
  (when (contains-nul? text-str)
    (raise-user-error 'split-tts-paragraphs "TTS text must not contain NUL bytes."))
  (define normalized (string-replace (string-replace text-str "\r\n" "\n") "\r" "\n"))
  (define raw-paras (regexp-split #px"\n[ \t]*\n+" normalized))
  (append-map (lambda (p) (split-paragraph-sentences p max-chars)) raw-paras))

;; ---------------------------------------------------------------------------
;; Edge TTS Message Parsers
;; ---------------------------------------------------------------------------

(define (parse-edge-header-lines header-str)
  (define ht (make-hash))
  (for ([raw-line (in-list (regexp-split #rx"\r?\n" header-str))])
    (define m (regexp-match #px"^([^:]+):(.*)$" raw-line))
    (when m
      (hash-set! ht
                 (string-downcase (string-trim (cadr m)))
                 (string-trim (caddr m)))))
  ht)

(define (parse-edge-text-headers msg-str)
  (define sep (regexp-match-positions #rx"\r\n\r\n" msg-str))
  (define header-part (if sep (substring msg-str 0 (caar sep)) msg-str))
  (parse-edge-header-lines header-part))

(define (parse-edge-binary-message bs)
  (cond
    [(or (not (bytes? bs)) (< (bytes-length bs) 2))
     (values #f #f)]
    [else
     (define header-len
       (bitwise-ior (arithmetic-shift (bytes-ref bs 0) 8)
                    (bytes-ref bs 1)))
     (define payload-start (+ 2 header-len))
     (cond
       [(> payload-start (bytes-length bs))
        (values #f #f)]
       [else
        (define header-str (bytes->string/utf-8 (subbytes bs 2 payload-start) #\?))
        (define headers (parse-edge-header-lines header-str))
        (define audio (subbytes bs payload-start))
        (values headers audio)])]))

;; ---------------------------------------------------------------------------
;; WebSocket Handshake & Synthesis Session
;; ---------------------------------------------------------------------------

(define (read-http-response-headers in)
  (define buf (open-output-bytes))
  (let loop ([count 0] [state 0])
    (when (> count max-http-header-bytes)
      (error 'edge-native-synthesize "WebSocket handshake response headers exceed limit"))
    (define b (read-byte in))
    (when (eof-object? b)
      (error 'edge-native-synthesize "Unexpected EOF during WebSocket handshake"))
    (write-byte b buf)
    (define next-state
      (cond
        [(and (= state 0) (= b 13)) 1]
        [(and (= state 1) (= b 10)) 2]
        [(and (= state 2) (= b 13)) 3]
        [(and (= state 3) (= b 10)) 4]
        [(= b 13) 1]
        [else 0]))
    (if (= next-state 4)
        (bytes->string/utf-8 (get-output-bytes buf) #\?)
        (loop (add1 count) next-state))))

(define (parse-http-handshake-response raw-hdrs)
  (define lines (regexp-split #rx"\r\n" raw-hdrs))
  (when (null? lines)
    (error 'edge-native-synthesize "Empty HTTP handshake response"))
  (define status-line (car lines))
  (define status-m (regexp-match #px"^HTTP/1\\.[01]\\s+([0-9]{3})\\b" status-line))
  (unless status-m
    (error 'edge-native-synthesize "Malformed HTTP status line: ~a" status-line))
  (define status-code (string->number (cadr status-m)))
  (define hdrs (make-hash))
  (for ([line (in-list (cdr lines))])
    (define m (regexp-match #px"^([^:]+):(.*)$" line))
    (when m
      (hash-set! hdrs
                 (string-downcase (string-trim (cadr m)))
                 (string-trim (caddr m)))))
  (values status-code status-line hdrs))

(define (open-edge-connection host port tls?)
  (if tls?
      (let ([ctx (ssl-make-client-context 'auto)])
        (ssl-load-default-verify-sources! ctx)
        (ssl-set-verify! ctx #t)
        (ssl-connect host port ctx))
      (tcp-connect host port)))

(define (build-edge-request-target ws-path conn-id)
  (define gec (compute-sec-ms-gec))
  (define sep (if (string-contains? ws-path "?") "&" "?"))
  (string-append ws-path
                 sep
                 "TrustedClientToken=" edge-trusted-client-token
                 "&ConnectionId=" conn-id
                 "&Sec-MS-GEC=" gec
                 "&Sec-MS-GEC-Version=" edge-sec-ms-gec-version))

(define (perform-ws-handshake in out host port tls? ws-path)
  (define conn-id (random-hex-id 16))
  (define ws-key (bytes->string/utf-8 (base64-encode (crypto-random-bytes 16) #"")))
  (define expected-accept (compute-ws-accept-key ws-key))
  (define target (build-edge-request-target ws-path conn-id))
  (define host-header
    (if (or (and tls? (= port 443)) (and (not tls?) (= port 80)))
        host
        (format "~a:~a" host port)))
  (define req
    (string-append
     "GET " target " HTTP/1.1\r\n"
     "Host: " host-header "\r\n"
     "Upgrade: websocket\r\n"
     "Connection: Upgrade\r\n"
     "Sec-WebSocket-Key: " ws-key "\r\n"
     "Sec-WebSocket-Version: 13\r\n"
     "Pragma: no-cache\r\n"
     "Cache-Control: no-cache\r\n"
     "Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold\r\n"
     "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
     "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0\r\n"
     "\r\n"))
  (write-bytes (string->bytes/utf-8 req) out)
  (flush-output out)

  (define raw-hdrs (read-http-response-headers in))
  (define-values (status-code status-line hdrs) (parse-http-handshake-response raw-hdrs))
  (unless (= status-code 101)
    (error 'edge-native-synthesize "WebSocket upgrade rejected (~a)" status-line))
  (define upgrade-hdr (string-downcase (hash-ref hdrs "upgrade" "")))
  (unless (string-contains? upgrade-hdr "websocket")
    (error 'edge-native-synthesize "WebSocket upgrade header missing in 101 response"))
  (define accept-hdr (hash-ref hdrs "sec-websocket-accept" ""))
  (unless (string=? accept-hdr expected-accept)
    (error 'edge-native-synthesize "Invalid Sec-WebSocket-Accept header in handshake response")))

(define (read-ws-message in out)
  (let loop ([frag-opcode #f] [frag-buf #f])
    (define fr (ws-read-frame in))
    (cond
      [(eof-object? fr) (values 'eof #"")]
      [else
       (define op (ws-frame-opcode fr))
       (define payload (ws-frame-payload fr))
       (define fin? (ws-frame-fin? fr))
       (cond
         [(= op ws-opcode-ping)
          (write-bytes (ws-encode-frame ws-opcode-pong payload #:masked? #t) out)
          (flush-output out)
          (loop frag-opcode frag-buf)]
         [(= op ws-opcode-pong)
          (loop frag-opcode frag-buf)]
         [(= op ws-opcode-close)
          (with-handlers ([exn:fail? void])
            (write-bytes (ws-encode-frame ws-opcode-close #"" #:masked? #t) out)
            (flush-output out))
          (values 'close payload)]
         [(or (= op ws-opcode-text) (= op ws-opcode-binary))
          (if fin?
              (values (if (= op ws-opcode-text) 'text 'binary) payload)
              (let ([buf (open-output-bytes)])
                (write-bytes payload buf)
                (loop op buf)))]
         [(= op ws-opcode-continuation)
          (unless frag-buf
            (error 'edge-native-synthesize "Unexpected WebSocket continuation frame"))
          (write-bytes payload frag-buf)
          (if fin?
              (values (if (= frag-opcode ws-opcode-text) 'text 'binary)
                      (get-output-bytes frag-buf))
              (loop frag-opcode frag-buf))]
         [else
          (error 'edge-native-synthesize "Unsupported WebSocket opcode: ~a" op)])])))

(define (synthesize-single-chunk ssml host port tls? ws-path output-format max-bytes)
  (define-values (in out) (open-edge-connection host port tls?))
  (dynamic-wind
    void
    (lambda ()
      (perform-ws-handshake in out host port tls? ws-path)
      (define cfg-msg (build-edge-speech-config-message #:output-format output-format))
      (define ssml-msg (build-edge-ssml-message ssml))
      (write-bytes (ws-encode-frame ws-opcode-text cfg-msg #:masked? #t) out)
      (write-bytes (ws-encode-frame ws-opcode-text ssml-msg #:masked? #t) out)
      (flush-output out)

      (define audio-out (open-output-bytes))
      (let loop ([total 0])
        (define-values (kind payload) (read-ws-message in out))
        (cond
          [(or (eq? kind 'eof) (eq? kind 'close))
           (get-output-bytes audio-out)]
          [(eq? kind 'text)
           (define hdrs (parse-edge-text-headers (bytes->string/utf-8 payload #\?)))
           (define path-val (string-downcase (hash-ref hdrs "path" "")))
           (if (string=? path-val "turn.end")
               (begin
                 (with-handlers ([exn:fail? void])
                   (write-bytes (ws-encode-frame ws-opcode-close #"" #:masked? #t) out)
                   (flush-output out))
                 (get-output-bytes audio-out))
               (loop total))]
          [(eq? kind 'binary)
           (define-values (hdrs chunk) (parse-edge-binary-message payload))
           (if (and hdrs
                    (string=? (string-downcase (hash-ref hdrs "path" "")) "audio")
                    (bytes? chunk)
                    (> (bytes-length chunk) 0))
               (let ([next-total (+ total (bytes-length chunk))])
                 (when (> next-total max-bytes)
                   (error 'edge-native-synthesize
                          "TTS audio output exceeds ~a byte limit."
                          max-bytes))
                 (write-bytes chunk audio-out)
                 (loop next-total))
               (loop total))])))
    (lambda ()
      (with-handlers ([exn:fail? void]) (close-input-port in))
      (with-handlers ([exn:fail? void]) (close-output-port out)))))

(define (edge-native-synthesize text
                                #:voice [voice default-edge-native-voice]
                                #:rate [rate #f]
                                #:pitch [pitch "+0Hz"]
                                #:volume [volume "+0%"]
                                #:out-file [out-file #f]
                                #:host [host (default-edge-native-host)]
                                #:port [port (default-edge-native-port)]
                                #:tls? [tls? (default-edge-native-tls?)]
                                #:path [ws-path default-edge-native-path]
                                #:output-format [output-format default-edge-native-output-format]
                                #:max-chunk-chars [max-chunk-chars default-edge-native-max-chunk-chars]
                                #:timeout-secs [timeout-secs 30]
                                #:max-audio-bytes [max-audio-bytes default-max-audio-bytes])
  (define out-str (and out-file (if (path? out-file) (path->string out-file) out-file)))
  (define voice-val (if (and voice (not (string=? (string-trim (if (path? voice) (path->string voice) voice)) "")))
                        voice
                        default-edge-native-voice))
  (with-handlers ([exn:fail?
                   (lambda (e)
                     (tts-result #f 'edge-native out-str (exn-message e) #f #f))])
    (when out-str
      (unless (valid-edge-path? out-str)
        (raise-user-error 'edge-native-synthesize "Invalid edge-native output path: ~s" out-str)))
    (define chunks (split-tts-paragraphs text #:max-chars max-chunk-chars))
    (when (null? chunks)
      (raise-user-error 'edge-native-synthesize "TTS text is empty."))
    (define ssml-chunks
      (for/list ([chunk (in-list chunks)])
        (build-edge-ssml chunk
                         #:voice voice-val
                         #:rate rate
                         #:pitch pitch
                         #:volume volume)))
    (define effective-timeout
      (if (and (rational? timeout-secs) (> timeout-secs 0))
          timeout-secs
          30))
    (define cust (make-custodian))
    (define result-box (box #f))
    (define err-box (box #f))
    (dynamic-wind
      void
      (lambda ()
        (define worker
          (parameterize ([current-custodian cust])
            (thread
             (lambda ()
               (with-handlers ([exn:fail? (lambda (e) (set-box! err-box (exn-message e)))])
                 (define combined (open-output-bytes))
                 (let loop ([remaining ssml-chunks] [total 0])
                   (unless (null? remaining)
                     (define budget (- max-audio-bytes total))
                     (define part
                       (synthesize-single-chunk (car remaining)
                                                host
                                                port
                                                tls?
                                                ws-path
                                                output-format
                                                budget))
                     (define next-total (+ total (bytes-length part)))
                     (when (> next-total max-audio-bytes)
                       (error 'edge-native-synthesize
                              "TTS audio output exceeds ~a byte limit."
                              max-audio-bytes))
                     (write-bytes part combined)
                     (loop (cdr remaining) next-total)))
                 (set-box! result-box (get-output-bytes combined)))))))
        (cond
          [(not (sync/timeout effective-timeout worker))
           (tts-result #f
                       'edge-native
                       out-str
                       (format "edge-native timed out after ~as" effective-timeout)
                       #f
                       #f)]
          [(unbox err-box)
           (tts-result #f 'edge-native out-str (unbox err-box) #f #f)]
          [else
           (define audio-bytes (unbox result-box))
           (cond
             [(or (not (bytes? audio-bytes)) (zero? (bytes-length audio-bytes)))
              (tts-result #f 'edge-native out-str "edge-native received no audio data." #f #f)]
             [else
              (when out-str
                (display-to-file audio-bytes out-str #:exists 'truncate/replace))
              (tts-result #t 'edge-native out-str #f audio-bytes "audio/mpeg")])]))
      (lambda ()
        (with-handlers ([exn:fail? void])
          (custodian-shutdown-all cust))))))
