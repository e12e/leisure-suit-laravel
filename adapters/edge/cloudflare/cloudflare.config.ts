import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "leisure-suit-laravel-edge",
    entrypoint: "./src/worker.js",
    compatibilityDate: "2025-04-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    domains: ["lsl.updraft.work"],
    assets: {
      runWorkerFirst: ["/api/*", "/u/*", "/assets/voice/*", "/shop", "/shop/*"],
    },
    triggers: [
      triggers.scheduled({
        schedule: "15 * * * *",
      }),
    ],
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        name: "lsl-edge-db",
        id: "f2f89094-83c5-4f66-81a8-d7c4672baf33",
      }),
      SITE_ASSETS: bindings.r2({
        name: "lsl-site-assets",
      }),
      SPONSOR_URL: bindings.text("https://github.com/sponsors/e12e"),
      WEBAUTHN_RP_ID: bindings.text("lsl.updraft.work"),
      WEBAUTHN_ORIGIN: bindings.text("https://lsl.updraft.work"),
      ADMIN_HANDLES: bindings.text("e12e"),
      SUPER_ADMIN_HANDLES: bindings.text("e12e"),
      EMAIL_VERIFICATION_REQUIRED: bindings.text("true"),
      EMAIL_FROM: bindings.text("Leisure Suit Laravel <auth@lsl.updraft.work>"),
      STATELESS_CHALLENGES: bindings.text("true"),
    },
  },
});
