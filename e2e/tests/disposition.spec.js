import { expect, test } from "@playwright/test";
import { createRoom, openTab, uploadSong } from "./helpers.js";

/*
 * Disposition du salon : sur ordinateur, tout tient sur un seul écran (barre du
 * salon, lecteur, discussion, ajout de média, liste) sans faire défiler la page ;
 * chaque zone défile seule si son contenu est trop long.
 */

/** Rectangles des zones du salon et dimensions de la page. */
const layout = (page) =>
  page.evaluate(() => {
    const box = (selector) => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
    };
    const doc = document.documentElement;
    return {
      viewport: { width: doc.clientWidth, height: doc.clientHeight },
      scroll: { width: doc.scrollWidth, height: doc.scrollHeight },
      bar: box(".room-bar"),
      player: box("app-sync-player"),
      chat: box("app-chat"),
      add: box(".add-panel"),
      list: box(".list-panel"),
    };
  });

for (const viewport of [
  { width: 1440, height: 820 },
  { width: 1280, height: 720 },
]) {
  test(`ordinateur ${viewport.width}×${viewport.height} : tout le salon visible sans défiler`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await createRoom(page, "Alex");
    for (let i = 1; i <= 5; i++) await uploadSong(page, `Morceau ${i}`);
    await page.locator(".media-actions button", { hasText: "▶" }).first().click();
    await expect(page.locator("app-sync-player .controls")).toBeVisible();

    const zones = await layout(page);
    // La page elle-même ne défile pas.
    expect(zones.scroll.height).toBeLessThanOrEqual(zones.viewport.height);
    expect(zones.scroll.width).toBeLessThanOrEqual(zones.viewport.width);
    // Chaque zone est entièrement à l'écran.
    for (const name of ["bar", "player", "chat", "add", "list"]) {
      expect(zones[name].top, name).toBeGreaterThanOrEqual(0);
      expect(zones[name].bottom, name).toBeLessThanOrEqual(zones.viewport.height + 1);
      expect(zones[name].height, name).toBeGreaterThan(name === "bar" ? 30 : 80);
    }
    // Lecteur et discussion côte à côte, ajout et liste côte à côte sous le lecteur.
    expect(zones.chat.left).toBeGreaterThanOrEqual(zones.player.right - 1);
    expect(zones.add.top).toBeGreaterThanOrEqual(zones.player.bottom - 1);
    expect(zones.list.left).toBeGreaterThanOrEqual(zones.add.right - 1);

    // Les commandes essentielles sont visibles en même temps.
    for (const locator of [
      page.locator("app-sync-player .controls .main"),
      page.locator("app-chat textarea, app-chat input").first(),
      page.getByRole("tab", { name: "Envoyer", exact: true }),
      page.locator(".media-card").first(),
      page.getByRole("button", { name: "Quitter", exact: true }),
    ]) {
      await expect(locator).toBeInViewport();
    }
  });
}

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
