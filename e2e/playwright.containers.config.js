import { defineConfig, devices } from "@playwright/test";

/*
 * Tests de navigateur DANS un conteneur (docker/compose.test.yml), contre
 * l'application construite comme en production avec une vraie base MongoDB.
 * Lancé par `node docker/run-tests.mjs e2e` : la pile (base + application)
 * est déjà démarrée et E2E_BASE_URL pointe vers elle, donc pas de webServer.
 *
 * Chromium joue tout : les tests de e2e/tests/ (ceux de la CI) puis ceux de
 * e2e/containers/ (formats de fichiers, parcours, accessibilité, responsive,
 * charge). Firefox et WebKit ne passent que les tests de fumée.
 */
const baseURL = process.env.E2E_BASE_URL;
const insecureURL = process.env.E2E_INSECURE_URL ?? "http://sharing.test:3000";
if (!baseURL) throw new Error("E2E_BASE_URL manque : lancer `node docker/run-tests.mjs e2e`.");

export default defineConfig({
  testDir: ".",
  // Un dossier par lot (E2E_GROUP, voir docker/run-tests.mjs) : chaque lancement vide son dossier de sortie.
  outputDir: `/results/artifacts/${process.env.E2E_GROUP ?? "tout"}`,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  // Une seule application et une seule base pour toute la suite.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  // « github » (sur la CI) : les tests en échec deviennent des annotations lisibles sur la page de l'exécution.
  reporter: [
    ["list"],
    ...(process.env.CI ? [["github"]] : []),
    ["html", { outputFolder: `/results/report/${process.env.E2E_GROUP ?? "tout"}`, open: "never" }],
  ],
  use: {
    ...devices["Desktop Chrome"],
    // Les tests lisent des médias : aucun son ne doit sortir.
    // `sharing.localhost` est une origine sécurisée pour Chromium (comme http://localhost) : le service
    // worker du partage direct (P2P) y marche. Chromium résoudrait « *.localhost » vers lui-même : on le
    // renvoie vers le conteneur de l'application. Le cas d'une origine HTTP NON sécurisée a son test
    // (insecure-origin.spec.js, qui lance son propre navigateur).
    // Dans Docker, les « adresses locales masquées » (mDNS) de WebRTC ne se résolvent pas : sans le
    // dernier réglage, deux navigateurs du même conteneur ne peuvent pas ouvrir de canal P2P.
    launchOptions: {
      args: ["--mute-audio", "--host-resolver-rules=MAP sharing.localhost app, MAP strict.localhost app-strict", "--disable-features=WebRtcHideLocalIpsWithMdns"],
    },
    locale: "fr-FR",
    baseURL,
    // Pas de trace : elle enregistre le contenu des médias (jusqu'à 35 Mo par test) en mémoire. Les captures
    // d'écran des échecs suffisent, et les parcours en captures (walkthrough.spec.js) montrent l'application.
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", testMatch: ["tests/**/*.spec.js", "containers/**/*.spec.js"], testIgnore: /smoke-browsers/ },
    // Firefox et WebKit résolvent « *.localhost » vers eux-mêmes : ils joignent l'application par le nom
    // HTTP « sharing.test » (origine non sécurisée, ce qui teste aussi ce cas chez eux).
    { name: "firefox", use: { ...devices["Desktop Firefox"], baseURL: insecureURL, launchOptions: {} }, testMatch: /smoke-browsers/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], baseURL: insecureURL, launchOptions: {} }, testMatch: /smoke-browsers/ },
  ],
});
