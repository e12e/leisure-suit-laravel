#lang racket/base

(require rackunit
         racket/bytes
         racket/file
         racket/list
         racket/port
         racket/string
         racket/tcp
         "../adapters/ai/tts.rkt"
         "../adapters/ai/tts-edge-native.rkt")

;; ---------------------------------------------------------------------------
;; Pure Crypto, RFC 6455 Handshake & Timestamp Helper Tests
;; ---------------------------------------------------------------------------

(test-case "sha256-hex matches NIST FIPS 180-4 test vectors"
  (check-equal? (sha256-hex "")
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
  (check-equal? (sha256-hex "abc")
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
  (check-equal? (sha256-hex "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")
                "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"))

(test-case "compute-ws-accept-key matches RFC 6455 section 1.3 vector"
  (check-equal? (compute-ws-accept-key "dGhlIHNhbXBsZSBub25jZQ==")
                "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="))

(test-case "compute-sec-ms-gec buckets timestamps in 5-minute intervals"
  (define t1 (compute-sec-ms-gec 1700000100))
  (define t2 (compute-sec-ms-gec 1700000250))
  (define t3 (compute-sec-ms-gec 1700000400))
  (check-equal? (string-length t1) 64)
  (check-true (regexp-match? #px"^[0-9A-F]{64}$" t1))
  (check-equal? t1 t2)
  (check-not-equal? t1 t3))

(test-case "format-edge-timestamp formats UTC timestamps deterministically"
  (check-equal? (format-edge-timestamp 0)
                "Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)"))

;; ---------------------------------------------------------------------------
;; RFC 6455 Frame Encoding & Decoding Tests
;; ---------------------------------------------------------------------------

(test-case "ws-encode-frame and ws-decode-frame round-trip short, 16-bit, and 64-bit frames"
  ;; Short masked text frame with deterministic mask key
  (define mask #"\x37\xfa\x21\x3d")
  (define short-encoded
    (ws-encode-frame ws-opcode-text #"Hello" #:masked? #t #:mask-key mask))
  ;; RFC 6455 section 5.7 masked "Hello" example bytes
  (check-equal? short-encoded #"\x81\x85\x37\xfa\x21\x3d\x7f\x9f\x4d\x51\x58")
  (define short-decoded (ws-decode-frame short-encoded))
  (check-equal? short-decoded (ws-frame #t ws-opcode-text #t #"Hello"))

  ;; Medium 16-bit extended length (300 bytes)
  (define med-payload (make-bytes 300 65))
  (define med-encoded (ws-encode-frame ws-opcode-binary med-payload #:masked? #t #:mask-key mask))
  (check-equal? (bitwise-and (bytes-ref med-encoded 1) #x7f) 126)
  (define med-decoded (ws-decode-frame med-encoded))
  (check-equal? (ws-frame-opcode med-decoded) ws-opcode-binary)
  (check-equal? (ws-frame-payload med-decoded) med-payload)

  ;; Large 64-bit extended length (70000 bytes)
  (define big-payload (make-bytes 70000 90))
  (define big-encoded (ws-encode-frame ws-opcode-binary big-payload #:masked? #f))
  (check-equal? (bitwise-and (bytes-ref big-encoded 1) #x7f) 127)
  (define big-decoded (ws-decode-frame big-encoded))
  (check-equal? (ws-frame-fin? big-decoded) #t)
  (check-equal? (ws-frame-masked? big-decoded) #f)
  (check-equal? (bytes-length (ws-frame-payload big-decoded)) 70000)
  (check-equal? (ws-frame-payload big-decoded) big-payload)

  ;; Non-final continuation frame & control frame
  (define frag (ws-decode-frame (ws-encode-frame ws-opcode-text #"part1" #:fin? #f #:masked? #f)))
  (check-false (ws-frame-fin? frag))
  (check-equal? (ws-frame-payload frag) #"part1")

  ;; Payload limit enforcement
  (check-exn exn:fail?
             (lambda ()
               (ws-decode-frame med-encoded #:max-payload-bytes 100))))

;; ---------------------------------------------------------------------------
;; SSML Escaping, Validation & Paragraph Splitting Tests
;; ---------------------------------------------------------------------------

(test-case "xml-escape-text and build-edge-ssml escape XML entities and reject NUL or bad args"
  (check-equal? (xml-escape-text "Lefty's <Bar> & \"Lounge\"")
                "Lefty&apos;s &lt;Bar&gt; &amp; &quot;Lounge&quot;")
  (check-exn exn:fail:user? (lambda () (xml-escape-text "bad\0text")))

  (define ssml
    (build-edge-ssml "Show <ID> & \"cash\"."
                     #:voice "en-GB-SoniaNeural"
                     #:rate 0.85))
  (check-true (string-contains? ssml "xml:lang='en-GB'"))
  (check-true (string-contains? ssml "voice name='en-GB-SoniaNeural'"))
  (check-true (string-contains? ssml "rate='-15%'"))
  (check-true (string-contains? ssml "Show &lt;ID&gt; &amp; &quot;cash&quot;."))

  (check-exn exn:fail:user? (lambda () (build-edge-ssml "bad\0text")))
  (check-exn exn:fail:user? (lambda () (build-edge-ssml "   ")))
  (check-exn exn:fail:user? (lambda () (build-edge-ssml "Hi" #:voice "-evil")))
  (check-exn exn:fail:user? (lambda () (build-edge-ssml "Hi" #:voice "en-GB\r\nEvil")))
  (check-exn exn:fail:user? (lambda () (build-edge-ssml "Hi" #:rate 3.5)))
  (check-exn exn:fail:user? (lambda () (build-edge-ssml "Hi" #:pitch "loud"))))

(test-case "split-tts-paragraphs chunks paragraphs, long sentences, and overlong tokens"
  (check-equal? (split-tts-paragraphs "First paragraph.\n\nSecond paragraph.\r\n\r\nThird.")
                '("First paragraph." "Second paragraph." "Third."))
  (check-equal? (split-tts-paragraphs "   \n\n  ") '())
  (check-exn exn:fail:user? (lambda () (split-tts-paragraphs "has\0nul")))

  (define long-para
    "Sentence one is here. Sentence two follows closely! Sentence three wraps it up?")
  (define sentence-chunks (split-tts-paragraphs long-para #:max-chars 35))
  (check-true (>= (length sentence-chunks) 3))
  (for ([c (in-list sentence-chunks)])
    (check-true (<= (string-length c) 35)))

  (define word-chunks (split-tts-paragraphs "alpha beta gamma delta epsilon" #:max-chars 12))
  (check-equal? word-chunks '("alpha beta" "gamma delta" "epsilon"))

  (define hard-chunks (split-tts-paragraphs "abcdefghij" #:max-chars 4))
  (check-equal? hard-chunks '("abcd" "efgh" "ij")))

(test-case "parse-edge-binary-message extracts Path:audio payloads cleanly"
  (define hdr #"X-RequestId:abc123\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n")
  (define hlen (bytes-length hdr))
  (define payload (bytes-append (bytes (arithmetic-shift hlen -8) (bitwise-and hlen #xff))
                                hdr
                                #"MP3-CHUNK-DATA"))
  (define-values (hdrs audio) (parse-edge-binary-message payload))
  (check-equal? (hash-ref hdrs "path") "audio")
  (check-equal? (hash-ref hdrs "content-type") "audio/mpeg")
  (check-equal? audio #"MP3-CHUNK-DATA")

  (define-values (bad-hdrs bad-audio) (parse-edge-binary-message #"\x00\x50short"))
  (check-false bad-hdrs)
  (check-false bad-audio))

;; ---------------------------------------------------------------------------
;; Offline Loopback Mock WebSocket Server Helper
;; ---------------------------------------------------------------------------

(define (make-edge-binary-payload path-str body-bytes)
  (define hdr (string->bytes/utf-8
               (format "X-RequestId:mockreq\r\nContent-Type:audio/mpeg\r\nPath:~a\r\n" path-str)))
  (define hlen (bytes-length hdr))
  (bytes-append (bytes (arithmetic-shift hlen -8) (bitwise-and hlen #xff))
                hdr
                body-bytes))

(define (read-http-request-block in)
  (define buf (open-output-bytes))
  (let loop ([state 0])
    (define b (read-byte in))
    (cond
      [(eof-object? b) (bytes->string/utf-8 (get-output-bytes buf) #\?)]
      [else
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
           (loop next-state))])))

(define (extract-http-header req-str name-lower)
  (for/or ([line (in-list (regexp-split #rx"\r\n" req-str))])
    (define m (regexp-match #px"^([^:]+):(.*)$" line))
    (and m
         (string=? (string-downcase (string-trim (cadr m))) name-lower)
         (string-trim (caddr m)))))

(define (with-mock-edge-server handler proc)
  (define listener (tcp-listen 0 8 #t "127.0.0.1"))
  (define-values (_local-host local-port _remote-host _remote-port)
    (tcp-addresses listener #t))
  (define stop-evt (make-semaphore 0))
  (define server-cust (make-custodian))
  (define server-thread
    (parameterize ([current-custodian server-cust])
      (thread
       (lambda ()
         (let loop ()
           (define ready (sync stop-evt (tcp-accept-evt listener)))
           (unless (eq? ready stop-evt)
             (define in (car ready))
             (define out (cadr ready))
             (thread
              (lambda ()
                (dynamic-wind
                  void
                  (lambda () (with-handlers ([exn:fail? void]) (handler in out)))
                  (lambda ()
                    (with-handlers ([exn:fail? void]) (close-input-port in))
                    (with-handlers ([exn:fail? void]) (close-output-port out))))))
             (loop)))))))
  (dynamic-wind
    void
    (lambda () (proc local-port))
    (lambda ()
      (semaphore-post stop-evt)
      (with-handlers ([exn:fail? void]) (tcp-close listener))
      (with-handlers ([exn:fail? void]) (custodian-shutdown-all server-cust))
      (with-handlers ([exn:fail? void]) (sync/timeout 1 server-thread)))))

;; ---------------------------------------------------------------------------
;; Full Loopback WebSocket Round-Trip Tests
;; ---------------------------------------------------------------------------

(test-case "edge-native-synthesize completes full loopback WebSocket MP3 round-trip"
  (define observed-requests '())
  (define observed-ssmls '())
  (define pong-received? #f)
  (define lock (make-semaphore 1))

  (define (mock-handler in out)
    (define req (read-http-request-block in))
    (define req-line (car (regexp-split #rx"\r\n" req)))
    (define ws-key (extract-http-header req "sec-websocket-key"))
    (define accept (compute-ws-accept-key ws-key))
    (semaphore-wait lock)
    (set! observed-requests (append observed-requests (list req-line)))
    (semaphore-post lock)

    (write-bytes
     (string->bytes/utf-8
      (string-append
       "HTTP/1.1 101 Switching Protocols\r\n"
       "Upgrade: websocket\r\n"
       "Connection: Upgrade\r\n"
       "Sec-WebSocket-Accept: " accept "\r\n\r\n"))
     out)
    (flush-output out)

    ;; Client must send masked speech.config and masked ssml frames.
    (define cfg-frame (ws-read-frame in))
    (define ssml-frame (ws-read-frame in))
    (define ssml-str (bytes->string/utf-8 (ws-frame-payload ssml-frame) #\?))
    (when (and (ws-frame-masked? cfg-frame) (ws-frame-masked? ssml-frame))
      (semaphore-wait lock)
      (set! observed-ssmls (append observed-ssmls (list ssml-str)))
      (semaphore-post lock))

    ;; Send a Ping frame and verify client responds with a masked Pong.
    (write-bytes (ws-encode-frame ws-opcode-ping #"ping42" #:masked? #f) out)
    (flush-output out)
    (define pong-frame (ws-read-frame in))
    (when (and (ws-frame? pong-frame)
               (= (ws-frame-opcode pong-frame) ws-opcode-pong)
               (ws-frame-masked? pong-frame)
               (bytes=? (ws-frame-payload pong-frame) #"ping42"))
      (semaphore-wait lock)
      (set! pong-received? #t)
      (semaphore-post lock))

    ;; Send non-audio metadata binary frame (should be ignored) + fragmented audio + audio + turn.end.
    (define meta-bin (make-edge-binary-payload "audio.metadata" #"IGNORED"))
    (write-bytes (ws-encode-frame ws-opcode-binary meta-bin #:masked? #f) out)

    (define part1-bin (make-edge-binary-payload "audio" #"ID3-PART1-"))
    (define split-at 12)
    (write-bytes (ws-encode-frame ws-opcode-binary (subbytes part1-bin 0 split-at)
                                  #:fin? #f #:masked? #f)
                 out)
    (write-bytes (ws-encode-frame ws-opcode-continuation (subbytes part1-bin split-at)
                                  #:fin? #t #:masked? #f)
                 out)

    (define part2-bin (make-edge-binary-payload "audio" #"PART2"))
    (write-bytes (ws-encode-frame ws-opcode-binary part2-bin #:masked? #f) out)

    (write-bytes (ws-encode-frame ws-opcode-text "X-RequestId:mockreq\r\nPath:turn.end\r\n\r\n"
                                  #:masked? #f)
                 out)
    (flush-output out))

  (with-mock-edge-server
   mock-handler
   (lambda (port)
     ;; Multi-paragraph synthesis writing to an output file
     (define tmp-mp3 (make-temporary-file "lsl-edge-native-~a.mp3"))
     (dynamic-wind
       void
       (lambda ()
         (define res
           (edge-native-synthesize "First line.\n\nSecond <line> & more."
                                   #:voice "en-GB-SoniaNeural"
                                   #:rate 1.1
                                   #:out-file (path->string tmp-mp3)
                                   #:host "127.0.0.1"
                                   #:port port
                                   #:tls? #f))
         (check-true (tts-result-ok? res))
         (check-equal? (tts-result-backend res) 'edge-native)
         (check-equal? (tts-result-mime-type res) "audio/mpeg")
         (check-equal? (tts-result-audio-bytes res) #"ID3-PART1-PART2ID3-PART1-PART2")
         (check-equal? (file->bytes tmp-mp3) #"ID3-PART1-PART2ID3-PART1-PART2")
         (check-true pong-received?)
         (check-equal? (length observed-requests) 2)
         (check-true (string-contains? (car observed-requests) "TrustedClientToken="))
         (check-true (string-contains? (car observed-requests) "Sec-MS-GEC="))
         (check-equal? (length observed-ssmls) 2)
         (check-true (string-contains? (cadr observed-ssmls) "Second &lt;line&gt; &amp; more.")))
       (lambda ()
         (when (file-exists? tmp-mp3)
           (delete-file tmp-mp3))))

     ;; Wired through tts-speak and tts-synthesize (explicit and opt-in auto)
     (define synth-res
       (tts-synthesize "Show some ID."
                       #:backend 'edge-native
                       #:voice "en-GB-RyanNeural"
                       #:edge-native-host "127.0.0.1"
                       #:edge-native-port port
                       #:edge-native-tls? #f))
     (check-true (tts-result-ok? synth-res))
     (check-equal? (tts-result-backend synth-res) 'edge-native)
     (check-equal? (tts-result-mime-type synth-res) "audio/mpeg")
     (check-equal? (tts-result-audio-bytes synth-res) #"ID3-PART1-PART2")

     (define auto-res
       (tts-synthesize "Auto edge native."
                       #:backend 'auto
                       #:edge-native? #t
                       #:edge-native-host "127.0.0.1"
                       #:edge-native-port port
                       #:edge-native-tls? #f))
     (check-true (tts-result-ok? auto-res))
     (check-equal? (tts-result-backend auto-res) 'edge-native)
     (check-equal? (tts-result-audio-bytes auto-res) #"ID3-PART1-PART2"))))

(test-case "edge-native-synthesize handles HTTP rejection and invalid Sec-WebSocket-Accept cleanly"
  (with-mock-edge-server
   (lambda (in out)
     (read-http-request-block in)
     (write-bytes #"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n" out)
     (flush-output out))
   (lambda (port)
     (define res
       (edge-native-synthesize "Hello" #:host "127.0.0.1" #:port port #:tls? #f))
     (check-false (tts-result-ok? res))
     (check-equal? (tts-result-backend res) 'edge-native)
     (check-true (string-contains? (tts-result-error res) "403"))))

  (with-mock-edge-server
   (lambda (in out)
     (read-http-request-block in)
     (write-bytes
      #"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: wrong-key\r\n\r\n"
      out)
     (flush-output out))
   (lambda (port)
     (define res
       (edge-native-synthesize "Hello" #:host "127.0.0.1" #:port port #:tls? #f))
     (check-false (tts-result-ok? res))
     (check-true (string-contains? (tts-result-error res) "Sec-WebSocket-Accept"))))

  ;; Validation errors return structured #f tts-result
  (define bad-path (edge-native-synthesize "Hello" #:out-file "-evil.mp3"))
  (check-false (tts-result-ok? bad-path))
  (check-true (string-contains? (tts-result-error bad-path) "Invalid edge-native output path"))

  (define nul-res (edge-native-synthesize "Hello\0world"))
  (check-false (tts-result-ok? nul-res))
  (check-true (string-contains? (tts-result-error nul-res) "NUL")))
