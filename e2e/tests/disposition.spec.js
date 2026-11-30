import path from "node:path";
import { expect, test } from "@playwright/test";
import { createRoom, openTab, uploadCard, uploadSong } from "./helpers.js";

/*
 * Disposition du salon sur ordinateur : lecteur et discussion côte à côte dans
 * le premier écran, le cadre de la vidéo aux proportions de la vidéo (pas de
 * bandes noires), l'ajout de média et la liste dessous (la page défile).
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
      // L'image seule : nos contrôles sont sous la vidéo, dans le même cadre.
      stage: video ? box("app-sync-player .stage video") : null,
      videoRatio: video ? video.videoWidth / video.videoHeight : null,
      chat: box("app-chat .chat"),
      add: box(".add-panel"),
      list: box(".list-panel"),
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
    await uploadCard(page).getByRole("button", { name: "Envoyer" }).click();
    await page.locator(".media-card", { hasText: "clip" }).locator(".media-actions button", { hasText: "▶" }).click();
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
    // L'image a les proportions de la vidéo : pas de bandes noires.
    expect(Math.abs(zones.stage.width / zones.stage.height - zones.videoRatio)).toBeLessThan(0.02);
    // Vidéo au plus à la moitié de la hauteur de la fenêtre.
    expect(zones.stage.height).toBeLessThanOrEqual(zones.viewport.height * 0.5 + 1);
    // Ajout et liste dessous, côte à côte ; pas de défilement horizontal.
    expect(zones.add.top).toBeGreaterThanOrEqual(zones.player.bottom - 1);
    expect(zones.list.left).toBeGreaterThanOrEqual(zones.add.right - 1);
    expect(zones.scroll.width).toBeLessThanOrEqual(zones.viewport.width);

    // Les commandes essentielles du premier écran, puis l'ajout de média en défilant.
    await expect(page.locator("app-sync-player .controls .main")).toBeInViewport();
    await expect(page.locator("app-chat input").first()).toBeInViewport();
    const tab = page.getByRole("tab", { name: "En direct (P2P)", exact: true });
    await tab.scrollIntoViewIfNeeded();
    await expect(tab).toBeInViewport();
  });
}

test("ordinateur : avec un audio, la discussion garde 22rem de haut", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 });
  await createRoom(page, "Alex");
  await uploadSong(page, "Morceau");
  await page.locator(".media-actions button", { hasText: "▶" }).first().click();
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
