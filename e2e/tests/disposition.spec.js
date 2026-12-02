import path from "node:path";
import { expect, test } from "@playwright/test";
import { createRoom, openTab, uploadCard, uploadSong } from "./helpers.js";

/*
 * Disposition du salon sur ordinateur : lecteur et discussion côte à côte dans
 * le premier écran, le cadre de la vidéo en 16:9 (une vidéo d'autres proportions
 * y tient, réduite) ; dessous, l'ajout de média et les fichiers par participant,
 * moitié-moitié (la page défile).
 */
const CLIP = path.resolve(import.meta.dirname, "../fixtures/clip.mp4");

/** Rectangles des zones du salon et dimensions de la page. */
const layout = (page) =>
  page.evaluate(() => {
    const box = (selector) => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const doc = document.documentElement;
    const video = document.querySelector("app-sync-player video");
    return {
      viewport: { width: doc.clientWidth, height: doc.clientHeight },
      scroll: { width: doc.scrollWidth, height: doc.scrollHeight },
      bar: box(".room-bar"),
      player: box("app-sync-player .player"),
      // L'image seule : les commandes passent par-dessus son bas.
      stage: video ? box("app-sync-player .stage video") : null,
      videoRatio: video ? video.videoWidth / video.videoHeight : null,
      chat: box("app-chat .chat"),
      tree: box("app-media-tree .tree-card"),
      add: box(".add-panel"),
    };
  });

for (const viewport of [
  { width: 1440, height: 820 },
  { width: 1280, height: 720 },
]) {
  test(`ordinateur ${viewport.width}×${viewport.height} : lecteur et discussion dans le premier écran, la suite en dessous`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await createRoom(page, "Alex");
    await uploadCard(page).locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);
    await page.locator(".tree-card .file-row", { hasText: "clip" }).locator(".row.file").click();
    await page.waitForFunction(() => (document.querySelector("app-sync-player video")?.readyState ?? 0) >= 1);
    await page.evaluate(() => window.scrollTo(0, 0));

    const zones = await layout(page);
    // Lecteur et discussion côte à côte, entièrement visibles, à la même hauteur.
    for (const name of ["bar", "player", "chat"]) {
      expect(zones[name].top, name).toBeGreaterThanOrEqual(0);
      expect(zones[name].bottom, name).toBeLessThanOrEqual(zones.viewport.height + 1);
    }
    expect(zones.chat.left).toBeGreaterThanOrEqual(zones.player.right - 1);
    expect(Math.abs(zones.chat.height - zones.player.height)).toBeLessThanOrEqual(2);
    // Discussion de 380 px à droite ; le lecteur prend le reste de la largeur.
    expect(Math.abs(zones.chat.width - 380)).toBeLessThanOrEqual(2);
    expect(zones.player.width).toBeGreaterThan(zones.viewport.width / 2);
    // Cadre de taille fixe, en 16:9 (1080p), quelles que soient les proportions de
    // la vidéo (le clip de test est en 4:3 : il tient dedans, réduit).
    expect(zones.videoRatio).not.toBeCloseTo(16 / 9, 1);
    expect(Math.abs(zones.stage.width / zones.stage.height - 16 / 9)).toBeLessThan(0.02);
    // Le cadre tient dans la carte du lecteur.
    expect(zones.stage.left).toBeGreaterThanOrEqual(zones.player.left);
    expect(zones.stage.right).toBeLessThanOrEqual(zones.player.right);
    // Ajout et fichiers dessous, côte à côte, à parts égales ; pas de défilement horizontal.
    expect(zones.add.top).toBeGreaterThanOrEqual(zones.player.bottom - 1);
    expect(zones.tree.top).toBeGreaterThanOrEqual(zones.chat.bottom - 1);
    expect(zones.tree.left).toBeGreaterThanOrEqual(zones.add.right - 1);
    expect(Math.abs(zones.tree.width - zones.add.width)).toBeLessThanOrEqual(2);
    expect(zones.tree.right).toBeLessThanOrEqual(zones.viewport.width);
    expect(zones.scroll.width).toBeLessThanOrEqual(zones.viewport.width);

    // Les commandes essentielles du premier écran, puis l'ajout de média en défilant.
    await expect(page.locator("app-sync-player .controls .main")).toBeInViewport();
    await expect(page.locator("app-chat").getByRole("textbox", { name: "Message à envoyer au salon" })).toBeInViewport();
    const tab = page.getByRole("tab", { name: "En direct (P2P)", exact: true });
    await tab.scrollIntoViewIfNeeded();
    await expect(tab).toBeInViewport();
  });
}

test("dans un salon, la barre du salon est dans l'en-tête, à la place du nom du site", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 });
  await page.goto("/");
  await expect(page.locator("header").first()).toContainText("Sharing Platform");

  await createRoom(page, "Alex");
  const header = page.locator("body > app-root > header");
  await expect(header.locator(".room-bar h1.code")).toBeVisible();
  await expect(header.getByRole("button", { name: "Copier le lien" })).toBeVisible();
  await expect(header.locator(".participants li")).toContainText("Alex");
  await expect(header).not.toContainText("Sharing Platform");
  // Une seule barre : pas de seconde copie dans la page.
  await expect(page.locator(".room-bar")).toHaveCount(1);

  await page.getByRole("link", { name: "Accueil" }).click();
  await expect(header).toContainText("Sharing Platform");
  await expect(page.locator(".room-bar")).toHaveCount(0);
});

test("ordinateur : avec un audio, la discussion garde 22rem de haut", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 });
  await createRoom(page, "Alex");
  await uploadSong(page, "Morceau");
  await page.locator(".tree-card .row.file").first().click();
  await expect(page.locator("app-sync-player .controls")).toBeVisible();

  const zones = await layout(page);
  expect(zones.chat.height).toBeGreaterThanOrEqual(22 * 16 - 1);
});

test("téléphone : chaque onglet d'ajout tient dans l'écran", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 375, height: 740 },
    isMobile: true,
    hasTouch: true,
    locale: "fr-FR",
  });
  const page = await context.newPage();
  await createRoom(page, "Alex");

  for (const tab of ["Fichier local", "En direct (P2P)", "Envoyer"]) {
    await openTab(page, tab);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, tab).toBeLessThanOrEqual(0);
    const box = await page.getByRole("tab", { name: tab, exact: true }).boundingBox();
    expect(box.height, tab).toBeGreaterThanOrEqual(44);
  }
  await context.close();
});
