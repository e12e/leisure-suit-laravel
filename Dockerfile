FROM racket/racket:9.3-full

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    sqlite3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

RUN raco pkg install --auto --batch --name anaphoric https://github.com/SuzanneSoy/anaphoric.git \
 && raco pkg install --auto --batch ollama racketscript-compiler \
 && raco pkg install --link --auto --batch --name leisure-suit-laravel /app \
 && python3 scripts/build_browser.py

RUN mkdir -p /data
VOLUME ["/data"]

ENV LSL_WORLD=examples/leftys-crud-bar.lsl
EXPOSE 8080

CMD ["racket", "adapters/server/main.rkt", "--port", "8080", "--listen-ip", "0.0.0.0", "--db", "/data/lsl-world.sqlite", "--static-dir", "/app/dist"]
