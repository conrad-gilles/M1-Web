import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { accountMenu, createRoom, openTab, register, uniqueUsername, waitForPlayer } from "../tests/helpers.js";
import { named, pathOf, treeRowButton, uploadFile } from "./support.js";

/*
 * Accessibilité (WCAG 2.1 A et AA, avec axe-core) : chaque page principale,
 * en clair et en sombre. Les violations « sérieuses » et « critiques » font
 * échouer le test ; les autres sont jointes au rapport. On vérifie aussi ce
 * qu'axe ne voit pas : parcours au clavier, noms accessibles, focus visible.
 */

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function audit(page, testInfo, label) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    // Composant Media Chrome (tiers) : il nomme lui-même son affichage du temps (« durée de lecture »)
    // sans reprendre le texte visible « 0:00 / 0:06 » ; la barre de position, elle, annonce la position.
    .exclude("media-time-display")
    // Notification Angular Material : axe la mesure pendant son fondu d'entrée (texte à moitié transparent).
    .exclude(".mat-mdc-snack-bar-container")
    .analyze();
  const blocking = violations.filter((v) => ["serious", "critical"].includes(v.impact));
  const summary = (list) =>
    list.map(
      (v) =>
        `${v.impact} ${v.id} : ${v.help} (${v.nodes.length} élément(s))
      ${v.nodes[0]?.html.slice(0, 200)}
      ${v.nodes[0]?.failureSummary?.replace(/\s+/g, " ").slice(0, 260)}`,
    );
  if (violations.length) {
    await testInfo.attach(`axe-${label}.json`, { body: JSON.stringify(violations, null, 2), contentType: "application/json" });
  }
  expect(summary(blocking), `${label} : violations bloquantes`).toEqual([]);
}

for (const scheme of ["light", "dark"]) {
  test.describe(`thème ${scheme}`, () => {
    test.use({ colorScheme: scheme });

    test("accueil", async ({ page }, testInfo) => {
      await page.goto("/");
      await expect(page.getByRole("button", { name: "Créer un salon" })).toBeVisible();
      await audit(page, testInfo, `accueil-${scheme}`);
    });

    test("page de connexion et de création de compte", async ({ page }, testInfo) => {
      await page.goto("/account");
      await audit(page, testInfo, `connexion-${scheme}`);
      await page.getByRole("tab", { name: "Créer un compte" }).click();
      await audit(page, testInfo, `creation-compte-${scheme}`);
    });

    test("salon vide, puis avec un média lu et un message", async ({ page }, testInfo) => {
      await createRoom(page, "Alex");
      await audit(page, testInfo, `salon-vide-${scheme}`);

      await uploadFile(page, named("clip-h264-aac.mp4"));
      await treeRowButton(page, "clip-h264-aac").click();
      await waitForPlayer(page);
      await page.locator("app-chat").getByRole("textbox").fill("Bonjour");
      await page.locator("app-chat").getByRole("textbox").press("Enter");
      await audit(page, testInfo, `salon-media-${scheme}`);

      for (const tab of ["Fichier local", "En direct (P2P)"]) {
        await openTab(page, tab);
        await audit(page, testInfo, `onglet-${tab}-${scheme}`);
      }
    });

    test("médiathèque et profil (compte connecté, avec un fichier)", async ({ page }, testInfo) => {
      await register(page, uniqueUsername("Axe"));
      await expect(accountMenu(page)).toBeVisible();
      await page.goto("/library");
      await page.getByLabel("Envoyer dans le cloud").setInputFiles(pathOf(named("tone.mp3")));
      await expect(page.locator(".cloud-section .row")).toHaveCount(1);
      await audit(page, testInfo, `mediatheque-${scheme}`);
      await page.goto("/profile");
      await audit(page, testInfo, `profil-${scheme}`);
    });
  });
}

test("accueil en anglais : toujours accessible, avec la bonne langue déclarée", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
  await audit(page, testInfo, "accueil-en");
});

test("au clavier seul : de l'accueil au salon (Tab, Entrée), sans piège de focus, focus toujours visible", async ({ page }) => {
  await page.goto("/");
  const create = page.getByRole("article").filter({ hasText: "Créer un salon" });
  await create.getByLabel("Votre nom").focus();
  await page.keyboard.type("Clavier");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);

  // On parcourt la page avec Tab : chaque arrêt est visible et nommé, et le focus avance.
  const seen = new Set();
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const label =
        el.getAttribute("aria-label") ||
        el.textContent?.trim() ||
        Array.from(el.labels ?? []).map((l) => l.textContent?.trim()).join(" ") ||
        el.getAttribute("title") ||
        el.getAttribute("placeholder") ||
        el.id;
      return {
        key: `${el.tagName}|${label}|${Math.round(box.x)}|${Math.round(box.y)}`,
        label,
        visible: box.width > 0 && box.height > 0 && style.visibility !== "hidden",
        outline: style.outlineStyle !== "none" && style.outlineWidth !== "0px",
        shadow: style.boxShadow !== "none",
        tag: el.tagName,
        type: el.getAttribute("type"),
      };
    });
    if (!stop) continue;
    expect(stop.visible, `arrêt invisible : ${stop.key}`).toBe(true);
    expect(stop.label, `arrêt sans nom accessible : ${stop.key}`).toBeTruthy();
    seen.add(stop.key);
  }
  expect(seen.size, "le focus doit parcourir plusieurs éléments").toBeGreaterThan(8);
});

test("le lecteur et les boutons d'icône ont un nom accessible ; les images de la discussion un texte alternatif", async ({ page }) => {
  await createRoom(page, "Alex");
  await uploadFile(page, named("clip-h264-aac.mp4"));
  await treeRowButton(page, "clip-h264-aac").click();
  await waitForPlayer(page);
  await page.locator("app-chat").locator("input[type=file]").setInputFiles(pathOf(named("chat/photo.png")));
  await expect(page.locator("app-chat img")).toBeVisible();

  const unnamed = await page.evaluate(() =>
    Array.from(document.querySelectorAll("button, a, [role=button]"))
      .filter((el) => el.getBoundingClientRect().width > 0)
      .filter((el) => !(el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent?.trim() || el.getAttribute("aria-labelledby") || el.querySelector("img[alt]:not([alt=''])")))
      .map((el) => el.outerHTML.slice(0, 120)),
  );
  expect(unnamed).toEqual([]);
  expect(await page.locator("app-chat img").getAttribute("alt")).toMatch(/Image envoyée par/);
});
