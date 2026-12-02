import { expect, test } from "@playwright/test";
import { createRoom, newPerson, register, uniqueUsername, waitForPlayer } from "../tests/helpers.js";
import { named, pathOf, treeRowButton, uploadFile } from "./support.js";

/*
 * Adaptation à toutes les tailles d'écran : du plus petit téléphone (320 px) à
 * un grand écran. Sur chaque page : aucun défilement horizontal, rien qui
 * dépasse de l'écran, et sur téléphone des cibles tactiles assez grandes. Une
 * capture de chaque page est jointe au rapport.
 */

const VIEWPORTS = [
  { name: "320x640", width: 320, height: 640, mobile: true },
  { name: "375x667", width: 375, height: 667, mobile: true },
  { name: "414x896", width: 414, height: 896, mobile: true },
  { name: "768x1024", width: 768, height: 1024, mobile: false },
  { name: "1024x768", width: 1024, height: 768, mobile: false },
  { name: "1440x900", width: 1440, height: 900, mobile: false },
  { name: "2560x1440", width: 2560, height: 1440, mobile: false },
];

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** Éléments cliquables visibles dont une dimension est trop petite pour un doigt (24 px : seuil WCAG 2.2). */
const tooSmall = (page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("button, a[href], [role=tab], summary, input[type=checkbox], input[type=radio]"))
      .filter((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.opacity !== "0" && !el.closest("[hidden]");
      })
      // Une case dans un <label> avec du texte : tout le libellé se clique, c'est lui la cible.
      .filter((el) => !(el.matches("input[type=checkbox], input[type=radio]") && el.closest("label")?.textContent?.trim()))
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width < 24 || box.height < 24;
      })
      .map((el) => `${el.tagName} « ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)} » ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`),
  );

for (const viewport of VIEWPORTS) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.mobile, isMobile: viewport.mobile });

    test("accueil", async ({ page }, testInfo) => {
      await page.goto("/");
      await expect(page.getByRole("button", { name: "Créer un salon" })).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await tooSmall(page)).toEqual([]);
      await testInfo.attach(`accueil-${viewport.name}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });

    test("salon avec un média, une discussion et les onglets d'ajout", async ({ page }, testInfo) => {
      await createRoom(page, "Alex");
      await uploadFile(page, named("clip-h264-aac.mp4"));
      await treeRowButton(page, "clip-h264-aac").click();
      await waitForPlayer(page);
      await page.locator("app-chat").getByRole("textbox").fill("Un message assez long pour voir comment il passe à la ligne sur un petit écran, avec un mot_très_long_sans_espace_qui_pourrait_déborder_de_la_bulle_de_discussion");
      await page.locator("app-chat").getByRole("textbox").press("Enter");
      await expect(page.locator("app-chat .messages li:not(.empty)")).toHaveCount(1);

      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await tooSmall(page)).toEqual([]);
      // Le lecteur et la discussion tiennent dans la largeur de l'écran.
      for (const selector of ["app-sync-player", "app-chat", ".tree-card"]) {
        const box = await page.locator(selector).first().boundingBox();
        expect(box.x, selector).toBeGreaterThanOrEqual(-1);
        expect(box.x + box.width, selector).toBeLessThanOrEqual(viewport.width + 1);
      }
      for (const tab of ["Fichier local", "En direct (P2P)", "Envoyer"]) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        expect(await overflow(page), `onglet ${tab}`).toBeLessThanOrEqual(0);
      }
      await testInfo.attach(`salon-${viewport.name}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });

    test("comptes : connexion, médiathèque avec un titre très long, profil", async ({ browser }, testInfo) => {
      const page = await newPerson(browser, { viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.mobile, isMobile: viewport.mobile });
      await page.goto("/account");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await page.getByRole("tab", { name: "Créer un compte" }).click();
      expect(await overflow(page)).toBeLessThanOrEqual(0);

      await register(page, uniqueUsername("Resp"));
      await expect(page.locator("header .account-menu")).toBeVisible();
      await page.goto("/library");
      await page.getByLabel("Envoyer dans le cloud").setInputFiles(pathOf({ file: "noms/" + "très-long-".repeat(11) + ".mp3" }));
      await expect(page.locator(".cloud-section .row")).toHaveCount(1);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await tooSmall(page)).toEqual([]);
      await testInfo.attach(`mediatheque-${viewport.name}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await page.goto("/profile");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await tooSmall(page)).toEqual([]);
      await testInfo.attach(`profil-${viewport.name}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });
  });
}

test("texte agrandi (zoom 200 %) : l'accueil et le salon restent utilisables sans défilement horizontal", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 400 }); // équivalent d'un écran de 1280 px à 200 %
  await page.goto("/");
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await createRoom(page, "Alex");
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await expect(page.locator("app-chat")).toBeVisible();
});

test("rotation d'un téléphone (portrait → paysage) pendant la lecture : le lecteur s'adapte", async ({ browser }) => {
  const page = await newPerson(browser, { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  await createRoom(page, "Alex");
  await uploadFile(page, named("clip-h264-aac.mp4"));
  await treeRowButton(page, "clip-h264-aac").click();
  await waitForPlayer(page);
  for (const size of [{ width: 667, height: 375 }, { width: 375, height: 667 }, { width: 812, height: 375 }]) {
    await page.setViewportSize(size);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const box = await page.locator("app-sync-player").boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
  }
});
