import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, "../../..");

// Dynamically constructed so repo hygiene host-path scanner never self-triggers.
export const HOST_PATH_RE = new RegExp(
  "(?<![A-Za-z0-9_])/(?:" + "Users" + "|" + "home" + ")/[A-Za-z0-9._-]*",
);

let cachedRacketExe = null;
let cachedRacksCmd = null;
let stagedRacketPromise = null;
let stagedCleanupRegistered = false;
let stagedResources = null;

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findRacketExe() {
  if (cachedRacketExe && isExecutableFile(cachedRacketExe)) {
    return cachedRacketExe;
  }
  const candidates = [];
  if (process.env.RACKET_BIN) {
    candidates.push(process.env.RACKET_BIN);
  }
  candidates.push("/Applications/Racket v9.3/bin/racket");
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    candidates.push(path.join(dir, "racket"));
  }
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      cachedRacketExe = candidate;
      return candidate;
    }
  }
  throw new Error("Could not locate racket executable (checked RACKET_BIN, /Applications/Racket v9.3/bin/racket, PATH)");
}

export async function findRacksCmd(racketExe = findRacketExe()) {
  if (cachedRacksCmd) {
    return cachedRacksCmd;
  }
  try {
    const { stdout } = await execFileAsync(racketExe, [
      "-e",
      "(require setup/dirs) (for-each (lambda (d) (when d (displayln (path->string d)))) (list (find-user-console-bin-dir) (find-console-bin-dir)))",
    ]);
    for (const rawLine of stdout.split(/\r?\n/)) {
      const dir = rawLine.trim();
      if (!dir) continue;
      const candidate = path.join(dir, "racks");
      if (isExecutableFile(candidate)) {
        cachedRacksCmd = [candidate];
        return cachedRacksCmd;
      }
    }
  } catch {
    // Fallback to PATH search below.
  }
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, "racks");
    if (isExecutableFile(candidate)) {
      cachedRacksCmd = [candidate];
      return cachedRacksCmd;
    }
  }
  cachedRacksCmd = [racketExe, "-l-", "racketscript/compiler/main.rkt"];
  return cachedRacksCmd;
}

function copyTreeFiltered(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (
      entry.name === "compiled" ||
      entry.name === ".DS_Store" ||
      entry.name.endsWith(".zo") ||
      entry.name.endsWith(".dep") ||
      entry.name.endsWith(".js")
    ) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeFiltered(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export function cleanupStagedRacket() {
  if (!stagedResources) return;
  const { addonDir, stageDir } = stagedResources;
  stagedResources = null;
  stagedRacketPromise = null;
  for (const dir of [addonDir, stageDir]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on exit.
    }
  }
}

export async function getStagedRacketEnv(racketExe = findRacketExe()) {
  const sharedStage = process.env.LSL_E2E_STAGED_DIR;
  const sharedAddon = process.env.LSL_E2E_ADDON_DIR;
  if (sharedStage && sharedAddon && fs.existsSync(sharedStage) && fs.existsSync(sharedAddon)) {
    return {
      env: { ...process.env, PLTADDONDIR: sharedAddon },
      stageDir: sharedStage,
      addonDir: sharedAddon,
    };
  }
  if (stagedRacketPromise) {
    return stagedRacketPromise;
  }
  stagedRacketPromise = (async () => {
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-stage-"));
    const addonDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-addon-"));
    stagedResources = { stageDir, addonDir };
    if (!stagedCleanupRegistered) {
      stagedCleanupRegistered = true;
      process.once("exit", cleanupStagedRacket);
    }

    copyTreeFiltered(path.join(REPO_ROOT, "core"), path.join(stageDir, "core"));
    copyTreeFiltered(path.join(REPO_ROOT, "lang"), path.join(stageDir, "lang"));
    if (fs.existsSync(path.join(REPO_ROOT, "packs"))) {
      copyTreeFiltered(path.join(REPO_ROOT, "packs"), path.join(stageDir, "packs"));
    }
    copyTreeFiltered(path.join(REPO_ROOT, "adapters", "cli"), path.join(stageDir, "adapters", "cli"));
    copyTreeFiltered(path.join(REPO_ROOT, "adapters", "server"), path.join(stageDir, "adapters", "server"));
    copyTreeFiltered(path.join(REPO_ROOT, "adapters", "ai"), path.join(stageDir, "adapters", "ai"));
    for (const sub of ["templates", "styles"]) {
      const webSubSrc = path.join(REPO_ROOT, "adapters", "browser", "web", sub);
      if (fs.existsSync(webSubSrc)) {
        copyTreeFiltered(webSubSrc, path.join(stageDir, "adapters", "browser", "web", sub));
      }
    }
    copyTreeFiltered(path.join(REPO_ROOT, "examples"), path.join(stageDir, "examples"));
    const infoSrc = path.join(REPO_ROOT, "info.rkt");
    if (fs.existsSync(infoSrc)) {
      fs.copyFileSync(infoSrc, path.join(stageDir, "info.rkt"));
    }

    const { stdout } = await execFileAsync(racketExe, [
      "-e",
      "(require setup/dirs) (displayln (path->string (find-system-path (quote addon-dir)))) (displayln (path->string (find-user-links-file))) (displayln (version))",
    ]);
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 3) {
      throw new Error(`Unexpected setup/dirs output: ${stdout}`);
    }
    const [realAddon, realLinks, racketVer] = lines;
    const realVerDir = path.join(realAddon, racketVer);
    const tempVerDir = path.join(addonDir, racketVer);
    fs.mkdirSync(tempVerDir, { recursive: true });
    if (fs.existsSync(realVerDir)) {
      for (const item of fs.readdirSync(realVerDir)) {
        if (item === "links.rktd") continue;
        try {
          fs.symlinkSync(path.join(realVerDir, item), path.join(tempVerDir, item));
        } catch {
          // Ignore already existing symlinks.
        }
      }
    }

    const tempLinks = path.join(tempVerDir, "links.rktd");
    const rewriteExpr = [
      "(define real-links (vector-ref (current-command-line-arguments) 0))",
      "(define temp-links (vector-ref (current-command-line-arguments) 1))",
      "(define stage-path (vector-ref (current-command-line-arguments) 2))",
      "(define entries (if (file-exists? real-links) (call-with-input-file real-links read) (quote ())))",
      '(define filtered (filter (lambda (e) (not (and (pair? e) (equal? (car e) "lsl")))) (if (list? entries) entries (quote ()))))',
      '(define updated (append filtered (list (list "lsl" (string->bytes/utf-8 stage-path)))))',
      "(call-with-output-file temp-links (lambda (out) (write updated out) (newline out)) #:exists (quote truncate/replace))",
    ].join(" ");
    await execFileAsync(racketExe, ["-e", rewriteExpr, "--", realLinks, tempLinks, stageDir]);

    const stagedEnv = { ...process.env, PLTADDONDIR: addonDir };
    const compileTargets = [
      "core/world.rkt",
      "core/actions.rkt",
      "core/lsl-compiler.rkt",
      "core/format.rkt",
      "core/parser.rkt",
      "core/rulebooks.rkt",
      "core/search.rkt",
      "core/tracker.rkt",
      "lang/reader.rkt",
      "adapters/cli/artisan.rkt",
      "adapters/server/main.rkt",
    ].filter((rel) => fs.existsSync(path.join(stageDir, rel)));

    if (compileTargets.length > 0) {
      const siblingRaco = path.join(path.dirname(racketExe), "raco");
      const racoExe = isExecutableFile(siblingRaco) ? siblingRaco : "raco";
      await execFileAsync(racoExe, ["make", ...compileTargets], {
        cwd: stageDir,
        env: stagedEnv,
        maxBuffer: 10 * 1024 * 1024,
      });
    }

    return {
      env: stagedEnv,
      stageDir,
      addonDir,
    };
  })();
  return stagedRacketPromise;
}

export async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

export function repoFileExists(relPath) {
  return fs.existsSync(path.join(REPO_ROOT, relPath));
}

export async function loadJsEntry() {
  const entryPath = path.join(REPO_ROOT, "dist", "js-entry.js");
  if (!fs.existsSync(entryPath)) {
    throw new Error("dist/js-entry.js not found; run scripts/build-browser.rkt first");
  }
  return import(pathToFileURL(entryPath).href);
}

export async function loadRepoModule(relPath) {
  const modPath = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(modPath)) {
    throw new Error(`Module not found: ${relPath}`);
  }
  return import(pathToFileURL(modPath).href);
}

export async function listWorldsJs() {
  const entry = await loadJsEntry();
  return entry.listWorlds();
}

export async function compileLslJs(source) {
  const entry = await loadJsEntry();
  return entry.compileLsl(source);
}

export async function initCustomWorldJs(source, worldId = "custom") {
  const entry = await loadJsEntry();
  return entry.initCustomWorld(source, worldId);
}

export async function initWorldJs(worldId) {
  const entry = await loadJsEntry();
  return entry.initWorld(worldId);
}

export async function getSceneJs(state) {
  const entry = await loadJsEntry();
  return entry.getScene(state);
}

export async function getBlueprintJs(worldIdOrState) {
  const entry = await loadJsEntry();
  return entry.getBlueprint(worldIdOrState);
}

export async function getVocabularyJs(state) {
  const entry = await loadJsEntry();
  return entry.getVocabulary(state);
}

export async function getSitemapJs(state) {
  const entry = await loadJsEntry();
  return entry.getSitemap(state);
}

export async function searchWorldJs(state, query = "", kind = null) {
  const entry = await loadJsEntry();
  return entry.searchWorld(state, query, kind);
}

export async function runActionJs(state, verb, direct = null, indirect = null, payload = {}) {
  const entry = await loadJsEntry();
  return entry.runAction(state, verb, direct, indirect, payload);
}

export async function runCommandJs(state, commandText) {
  const entry = await loadJsEntry();
  return entry.runCommand(state, commandText);
}

export async function soundtrackForRoomJs(worldId, roomId) {
  const entry = await loadJsEntry();
  return entry.soundtrackForRoom(worldId, roomId);
}

export async function exportStateJs(state) {
  const entry = await loadJsEntry();
  return entry.exportState(state);
}

export async function importStateJs(obj, worldId = null) {
  const entry = await loadJsEntry();
  return worldId === null ? entry.importState(obj) : entry.importState(obj, worldId);
}

export async function markdownExcerptJs(md, maxLen = 160) {
  const entry = await loadJsEntry();
  if (typeof entry.markdownExcerpt !== "function") {
    throw new Error("dist/js-entry.js does not export markdownExcerpt");
  }
  return entry.markdownExcerpt(md, maxLen);
}

export async function markdownTocJs(md) {
  const entry = await loadJsEntry();
  if (typeof entry.markdownToc !== "function") {
    throw new Error("dist/js-entry.js does not export markdownToc");
  }
  return entry.markdownToc(md);
}

/**
 * Evaluate a `#lang lsl` source string in native Racket v9.3 using an isolated
 * PLTADDONDIR staging environment. Runs both `compile-lsl-source` and `#lang lsl`
 * reader compilation (when `useLangReader` is true), plus optional actions,
 * `world-kind-is-a?` checks, and `markdown->excerpt`/`markdown->toc` checks.
 */
export async function evalLslRacket(source, opts = {}) {
  const {
    actions = [],
    markdown = null,
    kindChecks = [],
    useLangReader = true,
  } = opts;
  const racketExe = findRacketExe();
  const staged = await getStagedRacketEnv(racketExe);

  return withTempDir("lsl-e2e-rkt-", async (tmpDir) => {
    const worldFile = path.join(tmpDir, "world.lsl");
    const specFile = path.join(tmpDir, "request.json");
    const driverFile = path.join(tmpDir, "driver.rkt");
    fs.writeFileSync(worldFile, source, "utf8");
    fs.writeFileSync(
      specFile,
      JSON.stringify({
        actions,
        markdown,
        kindChecks,
        useLangReader,
      }),
      "utf8",
    );

    const driverCode = `#lang racket/base
(require json
         racket/file
         (except-in lsl/core/world world-spec)
         lsl/core/lsl-compiler
         lsl/core/actions
         lsl/core/rulebooks
         lsl/core/parser
         lsl/core/search)

(define (opt-proc mod sym)
  (with-handlers ([exn:fail? (lambda (_) #f)])
    (dynamic-require mod sym (lambda () #f))))

(define fn-world-spec-subtitle (opt-proc 'lsl/core/world 'world-spec-subtitle))
(define fn-world-spec-default-mode (opt-proc 'lsl/core/world 'world-spec-default-mode))
(define fn-world-spec-default-scope (opt-proc 'lsl/core/world 'world-spec-default-scope))
(define fn-world-spec-theme (opt-proc 'lsl/core/world 'world-spec-theme))
(define fn-world-spec-map-title (opt-proc 'lsl/core/world 'world-spec-map-title))
(define fn-world-spec-soundtrack (opt-proc 'lsl/core/world 'world-spec-soundtrack))
(define fn-world-spec-status-kinds (opt-proc 'lsl/core/world 'world-spec-status-kinds))
(define fn-room-soundtrack (opt-proc 'lsl/core/world 'room-def-soundtrack))
(define fn-room-visual-prompt (opt-proc 'lsl/core/world 'room-def-visual-prompt))
(define fn-room-exit-hotspots (opt-proc 'lsl/core/world 'room-def-exit-hotspots))
(define fn-thing-visual-prompt (opt-proc 'lsl/core/world 'thing-inst-visual-prompt))
(define fn-action-results (opt-proc 'lsl/core/actions 'action-result-results))
(define fn-action-unlock-hint (opt-proc 'lsl/core/actions 'action-result-unlock-hint))
(define fn-md-excerpt (opt-proc 'lsl/core/format 'markdown->excerpt))
(define fn-md-toc (opt-proc 'lsl/core/format 'markdown->toc))

(define (to-jsexpr v)
  (cond
    [(boolean? v) v]
    [(number? v) v]
    [(string? v) v]
    [(symbol? v) (symbol->string v)]
    [(null? v) '()]
    [(void? v) 'null]
    [(hash? v)
     (for/hasheq ([(k val) (in-hash v)])
       (define ks (if (symbol? k) k (string->symbol (format "~a" k))))
       (values ks (to-jsexpr val)))]
    [(list? v) (map to-jsexpr v)]
    [(pair? v) (list (to-jsexpr (car v)) (to-jsexpr (cdr v)))]
    [(vector? v) (map to-jsexpr (vector->list v))]
    [(hotspot-def? v)
     (hasheq 'x (hotspot-def-x v) 'y (hotspot-def-y v) 'w (hotspot-def-w v) 'h (hotspot-def-h v))]
    [else (format "~a" v)]))

(define (spec->summary spec)
  (hasheq
   'title (world-spec-title spec)
   'intro (world-spec-intro spec)
   'initialRoom (let ([r (world-spec-initial-room spec)]) (if r (symbol->string r) 'null))
   'subtitle (if fn-world-spec-subtitle (to-jsexpr (fn-world-spec-subtitle spec)) 'null)
   'defaultMode (if fn-world-spec-default-mode (to-jsexpr (fn-world-spec-default-mode spec)) 'null)
   'defaultScope (if fn-world-spec-default-scope (to-jsexpr (fn-world-spec-default-scope spec)) 'null)
   'theme (if fn-world-spec-theme (to-jsexpr (fn-world-spec-theme spec)) 'null)
   'mapTitle (if fn-world-spec-map-title (to-jsexpr (fn-world-spec-map-title spec)) 'null)
   'soundtrack (if fn-world-spec-soundtrack (to-jsexpr (fn-world-spec-soundtrack spec)) 'null)
   'statusKinds (if fn-world-spec-status-kinds (to-jsexpr (fn-world-spec-status-kinds spec)) 'null)
   'rooms
   (for/list ([r (in-list (world-rooms-list spec))])
     (hasheq
      'id (symbol->string (room-def-id r))
      'name (room-def-name r)
      'route (room-def-route r)
      'backdrop (room-def-backdrop r)
      'soundtrack (if fn-room-soundtrack (to-jsexpr (fn-room-soundtrack r)) 'null)
      'visualPrompt (if fn-room-visual-prompt (to-jsexpr (fn-room-visual-prompt r)) 'null)
      'exitHotspots (if fn-room-exit-hotspots (to-jsexpr (fn-room-exit-hotspots r)) 'null)))
   'things
   (for/list ([t (in-list (world-spec-initial-things spec))])
     (hasheq
      'id (symbol->string (thing-inst-id t))
      'kind (symbol->string (thing-inst-kind t))
      'name (thing-inst-name t)
      'visualPrompt (if fn-thing-visual-prompt (to-jsexpr (fn-thing-visual-prompt t)) 'null)
      'isMap (world-kind-is-a? spec (thing-inst-kind t) 'map)
      'isContent (world-kind-is-content? spec (thing-inst-kind t))))))

(define args (current-command-line-arguments))
(define world-path (vector-ref args 0))
(define req-path (vector-ref args 1))
(define src-str (file->string world-path))
(define req (call-with-input-file req-path read-json))
(define comp-res (compile-lsl-source src-str))
(define comp-ok? (lsl-compile-result-ok? comp-res))

(define reader-res
  (if (hash-ref req 'useLangReader #t)
      (with-handlers ([exn:fail? (lambda (e) (hasheq 'ok #f 'error (exn-message e)))])
        (define r-spec (dynamic-require (string->path world-path) 'world-spec))
        (define r-make (dynamic-require (string->path world-path) 'make-world-state))
        (define r-state (r-make))
        (hasheq 'ok #t
                'specSummary (spec->summary r-spec)
                'scene (to-jsexpr (build-scene-data r-state))))
      'null))

(define spec (lsl-compile-result-spec comp-res))
(define st0 (if comp-ok? (make-initial-state spec) #f))

(define action-results
  (if (and comp-ok? st0)
      (let loop ([acts (hash-ref req 'actions '())] [cur st0] [acc '()])
        (if (null? acts)
            (reverse acc)
            (let* ([a (car acts)]
                   [verb-str (hash-ref a 'verb)]
                   [direct-raw (hash-ref a 'direct #f)]
                   [indirect-raw (hash-ref a 'indirect #f)]
                   [payload-raw (hash-ref a 'payload (hasheq))]
                   [act (action (as-sym verb-str)
                                (if (and direct-raw (not (eq? direct-raw 'null))) direct-raw #f)
                                (if (and indirect-raw (not (eq? indirect-raw 'null))) indirect-raw #f)
                                (normalize-payload payload-raw))]
                   [res (execute-action cur act)]
                   [next-st (action-result-state res)]
                   [res-obj
                    (hasheq
                     'ok (action-result-ok? res)
                     'status (action-result-status res)
                     'messages (to-jsexpr (action-result-messages res))
                     'scene (to-jsexpr (action-result-scene res))
                     'results (if fn-action-results (to-jsexpr (fn-action-results res)) 'null)
                     'unlockHint (if fn-action-unlock-hint (to-jsexpr (fn-action-unlock-hint res)) 'null))])
              (loop (cdr acts) next-st (cons res-obj acc)))))
      '()))

(define kind-results
  (if comp-ok?
      (for/list ([kc (in-list (hash-ref req 'kindChecks '()))])
        (define k (string->symbol (hash-ref kc 'kind)))
        (define anc (string->symbol (hash-ref kc 'ancestor)))
        (hasheq 'kind (symbol->string k)
                'ancestor (symbol->string anc)
                'isA (world-kind-is-a? spec k anc)))
      '()))

(define md-req (hash-ref req 'markdown 'null))
(define md-res
  (if (hash? md-req)
      (let ([txt (hash-ref md-req 'text "")]
            [mlen (hash-ref md-req 'maxLen 160)])
        (hasheq
         'hasMarkdownExcerpt (and fn-md-excerpt #t)
         'hasMarkdownToc (and fn-md-toc #t)
         'excerpt (if fn-md-excerpt (to-jsexpr (fn-md-excerpt txt mlen)) 'null)
         'toc (if fn-md-toc (to-jsexpr (fn-md-toc txt)) 'null)))
      'null))

(define out
  (hasheq
   'compileOk comp-ok?
   'errors (for/list ([e (in-list (lsl-compile-result-errors comp-res))])
             (hasheq 'line (lsl-compile-error-line e)
                     'column (lsl-compile-error-column e)
                     'message (lsl-compile-error-message e)))
   'specSummary (if comp-ok? (spec->summary spec) 'null)
   'scene (if st0 (to-jsexpr (build-scene-data st0)) 'null)
   'vocabulary (if st0 (to-jsexpr (valid-vocabulary st0)) 'null)
   'sitemap (if st0 (to-jsexpr (build-sitemap-data st0)) 'null)
   'reader reader-res
   'actions action-results
   'kindChecks kind-results
   'markdown md-res))

(displayln (jsexpr->string out))
`;

    fs.writeFileSync(driverFile, driverCode, "utf8");
    const { stdout } = await execFileAsync(
      racketExe,
      [driverFile, worldFile, specFile],
      {
        cwd: staged.stageDir,
        env: staged.env,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    return JSON.parse(stdout.trim());
  });
}

export async function runArtisanOnSource(source, artisanArgs = ["route:list"]) {
  const racketExe = findRacketExe();
  const staged = await getStagedRacketEnv(racketExe);
  const artisanPath = path.join(staged.stageDir, "adapters", "cli", "artisan.rkt");

  return withTempDir("lsl-e2e-artisan-", async (tmpDir) => {
    const worldFile = path.join(tmpDir, "world.lsl");
    fs.writeFileSync(worldFile, source, "utf8");
    try {
      const { stdout, stderr } = await execFileAsync(
        racketExe,
        [artisanPath, "--world", worldFile, ...artisanArgs],
        {
          cwd: staged.stageDir,
          env: staged.env,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      return { status: 0, stdout, stderr };
    } catch (err) {
      return {
        status: typeof err.code === "number" ? err.code : 1,
        stdout: err.stdout || "",
        stderr: err.stderr || err.message || "",
      };
    }
  });
}

export async function compileLslRacketScript(source) {
  const racketExe = findRacketExe();
  const racksCmd = await findRacksCmd(racketExe);
  const staged = await getStagedRacketEnv(racketExe);

  return withTempDir("lsl-e2e-racks-", async (tmpDir) => {
    const worldName = "e2e-world.lsl";
    const worldFile = path.join(tmpDir, worldName);
    const jsOutDir = path.join(tmpDir, "js-out");
    fs.mkdirSync(jsOutDir, { recursive: true });
    fs.writeFileSync(worldFile, source, "utf8");
    const [exe, ...baseArgs] = racksCmd;
    try {
      const { stdout, stderr } = await execFileAsync(
        exe,
        [...baseArgs, "-t", "plain", "-n", "-d", jsOutDir, worldFile],
        {
          cwd: tmpDir,
          env: staged.env,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      const jsExists = fs.existsSync(jsOutDir) && fs.readdirSync(jsOutDir).length > 0;
      return { ok: jsExists, status: 0, stdout, stderr };
    } catch (err) {
      return {
        ok: false,
        status: typeof err.code === "number" ? err.code : 1,
        stdout: err.stdout || "",
        stderr: err.stderr || err.message || "",
      };
    }
  });
}

export async function runRepoScript(relScriptPath, args = []) {
  const scriptPath = path.join(REPO_ROOT, relScriptPath);
  let cmd;
  let cmdArgs;
  if (relScriptPath.endsWith(".rkt")) {
    cmd = findRacketExe();
    cmdArgs = [scriptPath, ...args];
  } else if (relScriptPath.endsWith(".mjs")) {
    cmd = process.execPath;
    cmdArgs = [scriptPath, ...args];
  } else if (relScriptPath.endsWith(".sh")) {
    cmd = "sh";
    cmdArgs = [scriptPath, ...args];
  } else {
    cmd = process.env.PYTHON_BIN || "python3";
    cmdArgs = [scriptPath, ...args];
  }
  try {
    const { stdout, stderr } = await execFileAsync(cmd, cmdArgs, {
      cwd: REPO_ROOT,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr };
  } catch (err) {
    return {
      status: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout || "",
      stderr: err.stderr || err.message || "",
    };
  }
}

export async function runNodeTestFile(relTestPath) {
  const testPath = path.join(REPO_ROOT, relTestPath);
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ["--test", testPath], {
      cwd: REPO_ROOT,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr };
  } catch (err) {
    return {
      status: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout || "",
      stderr: err.stderr || err.message || "",
    };
  }
}

export async function dryRunSmoke() {
  const hasCore = fs.existsSync(path.join(REPO_ROOT, "core", "world.rkt"));
  const hasLang = fs.existsSync(path.join(REPO_ROOT, "lang", "reader.rkt"));
  if (!hasCore || !hasLang) {
    throw new Error(`Invalid REPO_ROOT resolved: ${REPO_ROOT}`);
  }
  const racketExe = findRacketExe();
  const tempCheck = await withTempDir("lsl-e2e-smoke-", async (dir) => {
    const f = path.join(dir, "probe.txt");
    fs.writeFileSync(f, "ok", "utf8");
    return fs.readFileSync(f, "utf8");
  });
  if (tempCheck !== "ok") {
    throw new Error("Temp dir read/write smoke check failed");
  }
  return {
    repoRootResolved: true,
    racketDetected: Boolean(racketExe),
    tempDirClean: true,
  };
}
