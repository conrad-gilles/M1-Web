import path from "node:path";
import { expect, test } from "@playwright/test";
import { createRoom, gap, joinRoom, newPerson, openTab, player, seekTo } from "./helpers.js";

/*
 * Partage direct (P2P) : Alex garde le fichier sur son appareil, Sam le reçoit
 * directement de son navigateur (WebRTC), le lecteur le lit comme un fichier
 * en ligne (service worker, requêtes Range) et la lecture reste synchronisée.
 * Rien n'est envoyé au serveur ni au stockage.
 */
const CLIP = path.resolve(import.meta.dirname, "../fixtures/clip.mp4");

const p2pCard = (page) => page.locator("app-p2p-share");

async function shareLive(page, title) {
  await openTab(page, "En direct (P2P)");
  const card = p2pCard(page);
  await card.getByRole("textbox", { name: "Titre" }).fill(title);
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);
  // Le partage commence dès le choix du fichier : la durée lue ne s'affiche qu'un instant,
  // on attend donc directement le résultat.
  await expect(card.getByText("est partagé en direct depuis votre appareil")).toBeVisible();
}

const readyVideo = (page) =>
  page.waitForFunction(() => (document.querySelector("app-sync-player video")?.readyState ?? 0) >= 1, null, {
    timeout: 30_000,
  });

function watchUploads(page) {
  const uploads = [];
  page.on("request", (request) => {
    const multipart = (request.headers()["content-type"] ?? "").startsWith("multipart/");
    if (multipart || request.url().includes("backblazeb2.com")) uploads.push(request.url());
  });
  return uploads;
}

test("qualité adaptée : Sam voit ce que joue le lecteur d'Alex et pilote tout le salon", async ({ page, browser }) => {
  const uploads = watchUploads(page);
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  uploads.push(...watchUploads(sam));
  await joinRoom(sam, code, "Sam");

  await shareLive(page, "Film diffusé");
  await sam.locator(".tree-card .file-row", { hasText: "Film diffusé" }).locator(".row.file").click();
  await readyVideo(page);
  // Celui qui partage n'a pas de choix de qualité ; le spectateur, si.
  await expect(page.locator("app-sync-player .quality")).toHaveCount(0);
  await sam.getByRole("button", { name: "Adaptée" }).click();
  await expect(sam.getByRole("button", { name: "Adaptée" })).toHaveAttribute("aria-pressed", "true");
  await sam.waitForFunction(() => !!document.querySelector("app-sync-player video")?.srcObject, null, { timeout: 30_000 });
  expect(await sam.evaluate(() => document.querySelector("app-sync-player video").hasAttribute("src"))).toBe(false);

  // Lancement automatique : le lecteur d'Alex joue, Sam reçoit des images.
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(1);
  await expect
    .poll(() => sam.evaluate(() => document.querySelector("app-sync-player video").videoWidth), { timeout: 20_000 })
    .toBeGreaterThan(0);

  // Pause depuis les contrôles natifs de Sam : tout le salon s'arrête.
  await sam.evaluate(() => document.querySelector("app-sync-player video").pause());
  await expect.poll(async () => (await player(page)).paused).toBe(true);

  // Déplacement demandé par Sam : le lecteur d'Alex (la source) s'y place.
  await seekTo(sam, 5);
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(4.9);
  await expect(sam.locator("app-sync-player media-time-display")).toHaveAttribute("mediacurrenttime", /^5(\.|$)/);

  // Retour en qualité originale : le fichier, à la position du salon.
  await sam.getByRole("button", { name: "Originale" }).click();
  // On attend le nouveau lecteur (le fichier), pas l'ancien (la diffusion) qui disparaît.
  await sam.waitForFunction(
    () => (document.querySelector("app-sync-player video")?.currentSrc ?? "").includes("/p2p-stream/"),
    null,
    { timeout: 30_000 },
  );
  await readyVideo(sam);
  await expect.poll(async () => (await player(sam)).time).toBeGreaterThan(4.9);
  expect((await player(page)).paused).toBe(true);

  expect(uploads).toEqual([]);
});

test("dossier entier partagé en direct : Sam lit n'importe quel fichier du dossier d'Alex", async ({ page, browser }) => {
  const uploads = watchUploads(page);
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  uploads.push(...watchUploads(sam));
  await joinRoom(sam, code, "Sam");

  await openTab(page, "En direct (P2P)");
  const card = p2pCard(page);
  await card.locator("input[webkitdirectory]").setInputFiles(path.resolve(import.meta.dirname, "../fixtures/dossiers/alex/Ma série"));
  await expect(card.getByText("Dossier « Ma série » : 2 fichier(s) partagé(s) en direct")).toBeVisible();

  const ep02 = sam.locator(".tree-card .file-row", { hasText: "ep02.mp4" });
  // Dans la branche d'Alex, marqués « en direct ».
  const alexBranch = sam.locator('.tree-card li[role="treeitem"]:has(> .row.user:has-text("Alex"))');
  await expect(alexBranch.locator(".file-row", { hasText: "ep02.mp4" }).locator(".tag.p2p")).toHaveText("en direct");
  await expect(alexBranch.locator(".file-row", { hasText: "ep01.mp4" }).locator(".tag.p2p")).toHaveText("en direct");

  // Sam choisit le deuxième fichier : il vient directement du navigateur d'Alex.
  await ep02.locator(".row.file").click();
  await Promise.all([readyVideo(page), readyVideo(sam)]);
  expect(await sam.evaluate(() => document.querySelector("app-sync-player video").currentSrc)).toContain("/p2p-stream/");
  expect(await sam.evaluate(() => document.querySelector("app-sync-player video").duration)).toBeCloseTo(5, 0);
  await expect.poll(async () => (await player(sam)).time).toBeGreaterThan(1);

  expect(uploads).toEqual([]);
});

for (const quality of ["original", "adaptive"]) {
  test(`salon ouvert dans deux onglets chez Alex : Sam reçoit quand même le partage (qualité ${quality})`, async ({
    page,
    browser,
  }) => {
    const code = await createRoom(page, "Alex");
    // Deuxième onglet d'Alex : même navigateur, donc même participant, sans le fichier.
    const otherTab = await page.context().newPage();
    await otherTab.goto(`/rooms/${code}`);
    const sam = await newPerson(browser);
    await sam.addInitScript((q) => localStorage.setItem("sharing_platform_p2p_quality", q), quality);
    await joinRoom(sam, code, "Sam");

    await shareLive(page, "Film à deux onglets");
    await sam.locator(".tree-card .file-row", { hasText: "Film à deux onglets" }).locator(".row.file").click();

    await readyVideo(sam);
    const video = await sam.evaluate(() => {
      const v = document.querySelector("app-sync-player video");
      return { live: !!v.srcObject, src: v.currentSrc };
    });
    if (quality === "adaptive") expect(video.live).toBe(true);
    else expect(video.src).toContain("/p2p-stream/");
    await expect(sam.locator("app-sync-player [role=alert]")).toHaveCount(0);
  });
}

test("Sam lit en direct le fichier d'Alex, synchronisé, sans rien envoyer au serveur", async ({ page, browser }) => {
  const uploads = watchUploads(page);
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  uploads.push(...watchUploads(sam));
  await joinRoom(sam, code, "Sam");

  await shareLive(page, "Film en direct");
  const card = sam.locator(".tree-card .file-row", { hasText: "Film en direct" });
  await expect(card.locator(".tag.p2p")).toHaveText("en direct");
  // Pas de téléchargement par le serveur ; seulement en direct, depuis l'appareil d'Alex.
  await expect(card.locator("button.download:not(.p2p)")).toHaveCount(0);
  await expect(card.locator("button.download.p2p")).toHaveCount(1);

  await card.locator(".row.file").click();
  await Promise.all([readyVideo(page), readyVideo(sam)]);
  // Alex lit son propre fichier ; Sam, le flux reçu d'Alex.
  expect(await page.evaluate(() => document.querySelector("app-sync-player video").currentSrc)).toMatch(/^blob:/);
  expect(await sam.evaluate(() => document.querySelector("app-sync-player video").currentSrc)).toContain("/p2p-stream/");
  expect(await sam.evaluate(() => document.querySelector("app-sync-player video").duration)).toBeGreaterThan(7.5);

  // Lancement automatique dès que les deux ont chargé (Sam, par la connexion directe).
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(1.5);
  expect((await player(sam)).paused).toBe(false);
  expect(await gap(page, sam)).toBeLessThan(0.5);

  // Déplacement : Sam demande une autre partie du fichier à Alex.
  await seekTo(page, 5);
  await expect.poll(async () => (await player(sam)).time).toBeGreaterThan(5);
  await expect.poll(() => gap(page, sam)).toBeLessThan(0.5);

  expect(uploads).toEqual([]);
});

test("Alex recharge sa page : Sam est prévenu qu'Alex ne partage plus le fichier", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await shareLive(page, "Film en direct");

  await page.reload();
  // Après le rechargement, Alex est invité à choisir de nouveau son fichier…
  await sam.locator(".tree-card .file-row", { hasText: "Film en direct" }).locator(".row.file").click();
  await expect(page.locator("app-sync-player .local-pick")).toContainText("choisissez de nouveau ce fichier");
  // … et Sam sait pourquoi rien ne se lit.
  await expect(sam.locator("app-sync-player [role=alert]")).toContainText("Alex ne partage plus ce fichier");

  // Alex rechoisit son fichier : Sam réessaie et le lit.
  await page.locator("app-sync-player .local-pick input[type=file]").setInputFiles(CLIP);
  await sam.locator("app-sync-player").getByRole("button", { name: "Réessayer" }).click();
  await readyVideo(sam);
});

test("téléchargement direct : Sam télécharge le fichier qu'Alex partage (pendant la lecture) et un fichier local d'Alex, sans serveur", async ({
  page,
  browser,
}) => {
  const fs = await import("node:fs/promises");
  const uploads = watchUploads(page);
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  uploads.push(...watchUploads(sam));
  const serverDownloads = [];
  sam.on("request", (request) => {
    if (/\/api\/media\/[^/]+\/(download|stream)/.test(request.url()) || request.url().includes("backblazeb2.com")) {
      serverDownloads.push(request.url());
    }
  });
  await joinRoom(sam, code, "Sam");

  // Alex partage un fichier en direct et ajoute un fichier local (rien n'est envoyé).
  await shareLive(page, "Film diffusé");
  await openTab(page, "Fichier local");
  const local = page.locator("app-local-media");
  await local.getByRole("textbox", { name: "Titre" }).fill("Fichier local d'Alex");
  await local.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);
  await expect(local.getByText("chacun lira sa propre copie")).toBeVisible();

  // Sam lance le film d'Alex, puis le télécharge pendant la lecture.
  const film = sam.locator(".tree-card .file-row", { hasText: "Film diffusé" });
  await film.locator(".row.file").click();
  await readyVideo(sam);
  const [first] = await Promise.all([sam.waitForEvent("download"), film.locator("button.download.p2p").click()]);
  expect(first.suggestedFilename()).toBe("clip.mp4");
  expect(await fs.readFile(await first.path())).toEqual(await fs.readFile(CLIP));
  await expect.poll(async () => (await player(sam)).time).toBeGreaterThan(1); // la lecture continue

  // Et le fichier local d'Alex, qui ne passe jamais par le serveur.
  const other = sam.locator(".tree-card .file-row", { hasText: "Fichier local d'Alex" });
  const [second] = await Promise.all([sam.waitForEvent("download"), other.locator("button.download.p2p").click()]);
  expect(await fs.readFile(await second.path())).toEqual(await fs.readFile(CLIP));

  // Alex ne voit pas de bouton pour télécharger ses propres fichiers depuis lui-même.
  await expect(page.locator(".tree-card .file-row button.download.p2p")).toHaveCount(0);
  expect(uploads).toEqual([]);
  expect(serverDownloads).toEqual([]);
});
