import path from "node:path";
import { expect, test } from "@playwright/test";
import { SONG, createRoom, joinRoom, newPerson, player, register, uniqueUsername, uploadCard, waitForPlayer } from "./helpers.js";

/*
 * Bibliothèque perso : on garde ses médias d'un salon à l'autre, on les
 * ajoute à un salon sans les renvoyer, et les règles de suppression (le
 * fichier ne part qu'avec la bibliothèque).
 */

const CLIP = path.resolve(import.meta.dirname, "../fixtures/clip.mp4");
const account = (page) => page.locator("header .account");

async function signedUp(page, base = "Reese") {
  await register(page, uniqueUsername(base));
  await expect(account(page)).toBeVisible();
}

/** Envoie un fichier depuis la page « Ma bibliothèque ». */
async function uploadToLibrary(page, file = SONG, title = "La chanson") {
  await page.goto("/bibliotheque");
  const card = page.locator("article").filter({ hasText: "Envoyer un fichier" });
  await card.getByLabel("Titre").fill(title);
  await card.getByLabel("Fichier audio ou vidéo").setInputFiles(file);
  await card.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByText(`« ${title} » est dans votre bibliothèque.`)).toBeVisible();
}

/** Ajoute un élément de sa bibliothèque au salon, depuis l'onglet « Ma bibliothèque ». */
async function addFromLibrary(page, title) {
  await page.getByRole("tab", { name: "Ma bibliothèque" }).click();
  await page.getByRole("button", { name: `Ajouter « ${title} » au salon` }).click();
  await expect(page.getByText(`« ${title} » est ajouté au salon.`)).toBeVisible();
}

test("invité : pas d'onglet « Ma bibliothèque », et /bibliotheque mène à la connexion", async ({ page }) => {
  await createRoom(page, "Alex");
  await expect(page.getByRole("tab", { name: "Envoyer" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Ma bibliothèque" })).toHaveCount(0);

  await page.goto("/bibliotheque");
  await expect(page).toHaveURL(/\/connexion\?retour=%2Fbibliotheque$/);
});

test("envoi dans la bibliothèque, ajout au salon sans renvoi, lecture chez tout le monde", async ({ page, browser }) => {
  await signedUp(page);
  await uploadToLibrary(page);
  await expect(page.locator(".items li")).toContainText(["La chanson"]);
  await expect(page.locator(".usage")).toContainText("utilisés sur 2.0 Go");

  const code = await createRoom(page, "Reese");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  const uploads = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/media") && uploads.push(request));
  await addFromLibrary(page, "La chanson");

  // Sam voit le média et le lance : lecture pour les deux.
  const card = sam.locator(".media-card", { hasText: "La chanson" });
  await expect(card).toBeVisible();
  await card.locator(".media-actions button", { hasText: "▶" }).click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  await expect.poll(async () => (await player(sam)).time).toBeGreaterThan(1);
  expect(uploads).toEqual([]); // aucun envoi de fichier au salon
});

test("salon fermé par l'hôte : le média reste dans la bibliothèque et se rajoute dans un autre salon", async ({ page }) => {
  await signedUp(page, "Lou");
  await uploadToLibrary(page, SONG, "Gardée");
  await createRoom(page, "Lou");
  await addFromLibrary(page, "Gardée");

  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Fermer le salon" }).click();
  await expect(page).toHaveURL(/\/(\?.*)?$/);

  await page.goto("/bibliotheque");
  await expect(page.locator(".items li")).toContainText(["Gardée"]);

  await createRoom(page, "Lou");
  await addFromLibrary(page, "Gardée");
  await page.locator(".media-card", { hasText: "Gardée" }).locator(".media-actions button", { hasText: "▶" }).click();
  await waitForPlayer(page);
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(0.5);
});

test("« Garder aussi dans ma bibliothèque » : envoyé au salon et gardé pour la suite", async ({ page }) => {
  await signedUp(page, "Max");
  await createRoom(page, "Max");

  const card = uploadCard(page);
  await card.getByLabel("Titre").fill("Clip gardé");
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);
  await card.getByLabel("Garder aussi dans ma bibliothèque").check();
  await card.getByRole("button", { name: "Envoyer", exact: true }).click();

  await expect(page.locator(".media-card", { hasText: "Clip gardé" })).toBeVisible();
  // L'onglet bibliothèque le montre déjà.
  await page.getByRole("tab", { name: "Ma bibliothèque" }).click();
  await expect(page.locator("#panel-library")).toContainText("Clip gardé");

  await page.goto("/bibliotheque");
  await expect(page.locator(".items li")).toContainText(["Clip gardé"]);
});

test("élément supprimé de la bibliothèque : il disparaît aussi du salon, chez tout le monde", async ({ page, browser }) => {
  await signedUp(page, "Kim");
  await uploadToLibrary(page, SONG, "À retirer");
  const code = await createRoom(page, "Kim");
  await addFromLibrary(page, "À retirer");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await expect(sam.locator(".media-card", { hasText: "À retirer" })).toBeVisible();

  const library = await page.context().newPage();
  await library.goto("/bibliotheque");
  library.on("dialog", (dialog) => dialog.accept());
  await library.getByRole("button", { name: "Supprimer « À retirer » de ma bibliothèque" }).click();
  await expect(library.getByText("« À retirer » a été supprimé.")).toBeVisible();

  await expect(sam.locator(".media-card", { hasText: "À retirer" })).toHaveCount(0);
});

test("fichier local gardé dans la bibliothèque : ajouté au salon, chacun choisit sa copie, puis lecture", async ({ page }) => {
  await signedUp(page, "Ana");
  await page.goto("/bibliotheque");
  await page.getByLabel("Fichier sur votre appareil").setInputFiles(CLIP);
  await expect(page.getByText("« clip.mp4 » est dans votre bibliothèque (fichier local).")).toBeVisible();
  await expect(page.locator(".items li")).toContainText(["Fichier local"]);

  await createRoom(page, "Ana");
  await addFromLibrary(page, "clip.mp4");
  await page.locator(".media-card", { hasText: "clip.mp4" }).locator(".media-actions button", { hasText: "▶" }).click();

  // Le navigateur ne donne pas le chemin du fichier : on le choisit de nouveau.
  await page.locator("app-sync-player .local-pick input[type=file]").setInputFiles(CLIP);
  await waitForPlayer(page);
  expect(await page.evaluate(() => document.querySelector("app-sync-player video").currentSrc)).toMatch(/^blob:/);
});

test("téléphone 320 px : la page « Ma bibliothèque » ne déborde pas", async ({ browser }) => {
  const phone = await newPerson(browser, { viewport: { width: 320, height: 640 } });
  await signedUp(phone, "Eva");
  await uploadToLibrary(phone, SONG, "Une chanson au titre assez long pour un téléphone");

  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
