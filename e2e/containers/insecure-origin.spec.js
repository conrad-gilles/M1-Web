import { chromium, expect, test } from "@playwright/test";
import { uploadInput, named, pathOf, treeRow } from "./support.js";

/*
 * Application ouverte en HTTP sur un nom qui n'est pas « localhost » (essai
 * depuis un téléphone sur le réseau local : http://192.168.x.x:3000). Le
 * navigateur n'offre alors ni crypto.randomUUID ni service worker : la page du
 * salon doit quand même s'afficher et fonctionner (c'est ce qui était cassé :
 * page blanche à cause de crypto.randomUUID).
 */
test("origine HTTP non sécurisée : le salon s'affiche, on envoie un fichier, la discussion marche", async () => {
  // Origine HTTP qui n'est pas « localhost » : non sécurisée (docker/compose.test.yml).
  const baseURL = process.env.E2E_INSECURE_URL ?? "http://sharing.test:3000";
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    const page = await (await browser.newContext({ locale: "fr-FR", baseURL })).newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    await page.goto("/");
    await page.getByRole("article").filter({ hasText: "Créer un salon" }).getByLabel("Votre nom").fill("Alex");
    await page.getByRole("button", { name: "Créer un salon" }).click();
    await page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");

    await expect(page.locator("app-media-library")).toBeVisible();
    await uploadInput(page).setInputFiles(pathOf(named("tone.mp3")));
    await expect(treeRow(page, "tone")).toBeVisible({ timeout: 30_000 });

    await page.locator("app-chat").getByRole("textbox").fill("Ça marche sans HTTPS");
    await page.locator("app-chat").getByRole("textbox").press("Enter");
    await expect(page.locator("app-chat .messages")).toContainText("Ça marche sans HTTPS");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("origine HTTP non sécurisée : le partage direct (P2P) échoue tout de suite en disant pourquoi (HTTPS requis), et la discussion reste utilisable", async ({ browser }) => {
  // Le P2P a besoin d'un service worker, donc d'une origine sécurisée (HTTPS ou localhost). Sur
  // http://192.168.x.x il l'annonce aussitôt, au lieu d'attendre 15 s puis d'accuser le réseau.
  const baseURL = process.env.E2E_INSECURE_URL ?? "http://sharing.test:3000";
  const context = (name) => browser.newContext({ locale: "fr-FR", baseURL }).then((c) => c.newPage());
  const alex = await context("alex");
  const sam = await context("sam");
  await alex.goto("/");
  await alex.getByRole("article").filter({ hasText: "Créer un salon" }).getByLabel("Votre nom").fill("Alex");
  await alex.getByRole("button", { name: "Créer un salon" }).click();
  await alex.waitForURL(/\/rooms\/([A-Z2-9]{6})$/);
  await sam.goto(`/?code=${alex.url().split("/").pop()}`);
  await sam.getByRole("article").filter({ hasText: "Rejoindre un salon" }).getByLabel("Votre nom").fill("Sam");
  await sam.getByRole("button", { name: "Rejoindre le salon" }).click();
  await sam.waitForURL(/\/rooms\//);

  await alex.getByRole("tab", { name: "En direct (P2P)", exact: true }).click();
  await alex.locator("app-p2p-share input[type=file]:not([webkitdirectory])").setInputFiles(pathOf(named("tone.mp3")));
  await treeRow(sam, "tone").locator(".row.file").click();

  await expect(sam.locator("app-sync-player")).toContainText("connexion sécurisée (HTTPS ou localhost)", { timeout: 10_000 });
  await expect(sam.locator("app-sync-player")).not.toContainText("réseau trop strict");
  await sam.locator("app-chat").getByRole("textbox").fill("toujours là");
  await sam.locator("app-chat").getByRole("textbox").press("Enter");
  await expect(alex.locator("app-chat .messages")).toContainText("toujours là");
});
