import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  SONG,
  accountMenu,
  accountMenuItem,
  createRoom,
  joinRoom,
  newPerson,
  openRoomMenu,
  openTab,
  player,
  register,
  uniqueUsername,
  uploadCard,
  waitForPlayer,
} from "./helpers.js";

/*
 * « Ma médiathèque » (/library) : on garde ses médias d'un salon à l'autre,
 * on les ajoute à un salon sans les renvoyer (onglet « Mon compte »), et les
 * règles de suppression (le fichier ne part qu'avec la médiathèque).
 */

const CLIP = path.resolve(import.meta.dirname, "../fixtures/clip.mp4");
/** Ligne d'un média dans l'arborescence « Fichiers par participant » du salon. */
const fileRow = (page, title) => page.locator(".tree-card .file-row", { hasText: title });

async function signedUp(page, base = "Reese") {
  await register(page, uniqueUsername(base));
  await expect(accountMenu(page)).toBeVisible();
}

/** Envoie un fichier dans le cloud depuis « Ma médiathèque » (titre : le nom du fichier sans extension). */
async function uploadToLibrary(page, file = SONG) {
  await page.goto("/library");
  await page.getByLabel("Envoyer dans le cloud").setInputFiles(file);
  const title = path.basename(file).replace(/\.[^.]+$/, "");
  await expect(page.getByText(`« ${title} » est dans votre bibliothèque.`)).toBeVisible();
  return title;
}

/** Ajoute un élément de sa médiathèque au salon, depuis l'onglet « Mon compte ». */
async function addFromLibrary(page, title) {
  await openTab(page, "Mon compte");
  await page.getByRole("button", { name: `Ajouter « ${title} » au salon` }).click();
  await expect(page.getByText(`« ${title} » est ajouté au salon.`)).toBeVisible();
}

test("invité : pas d'onglet « Mon compte », et /library mène à la connexion", async ({ page }) => {
  await createRoom(page, "Alex");
  await expect(page.getByRole("tab", { name: "Envoyer" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Mon compte" })).toHaveCount(0);

  await page.goto("/library");
  await expect(page).toHaveURL(/\/account\?retour=%2Flibrary$/);
});

test("envoi dans le cloud, ajout au salon sans renvoi, rangé chez celui qui l'ajoute, lecture chez tout le monde", async ({
  page,
  browser,
}) => {
  await signedUp(page);
  await accountMenuItem(page, "Ma médiathèque");
  await expect(page.getByRole("heading", { name: "Ma médiathèque", level: 1 })).toBeVisible();
  const title = await uploadToLibrary(page);
  await expect(page.locator(".cloud-section .row")).toContainText([title]);
  await expect(page.locator(".usage")).toContainText("utilisés sur 2.0 Go");

  const code = await createRoom(page, "Reese");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  const uploads = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/media") && uploads.push(request));
  await addFromLibrary(page, title);
  await expect(page.locator("#panel-account .item", { hasText: title })).toContainText("Dans le salon");

  // Sam voit le média, rangé chez Reese, et le lance : lecture pour les deux.
  const reese = sam.locator('.tree-card li[role="treeitem"]', { has: sam.locator(".row.user .label", { hasText: "Reese" }) });
  await expect(reese.locator(".file-row", { hasText: title })).toBeVisible();
  await fileRow(sam, title).locator(".row.file").click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  await expect.poll(async () => (await player(sam)).time).toBeGreaterThan(1);
  expect(uploads).toEqual([]); // aucun envoi de fichier au salon
});

test("salon fermé par l'hôte : le média reste dans la médiathèque et se rajoute dans un autre salon", async ({ page }) => {
  await signedUp(page, "Lou");
  const title = await uploadToLibrary(page);
  await createRoom(page, "Lou");
  await addFromLibrary(page, title);

  page.on("dialog", (dialog) => dialog.accept());
  await openRoomMenu(page);
  await page.getByRole("button", { name: "Fermer le salon" }).click();
  await expect(page).toHaveURL(/\/(\?.*)?$/);

  await page.goto("/library");
  await expect(page.locator(".cloud-section .row")).toContainText([title]);

  await createRoom(page, "Lou");
  await addFromLibrary(page, title);
  await fileRow(page, title).locator(".row.file").click();
  await waitForPlayer(page);
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(0.5);
});

test("« Garder aussi dans ma bibliothèque » : envoyé au salon et gardé pour la suite", async ({ page }) => {
  await signedUp(page, "Max");
  await createRoom(page, "Max");

  const card = uploadCard(page);
  await card.getByRole("textbox", { name: "Titre" }).fill("Clip gardé");
  await card.getByLabel("Garder aussi dans ma bibliothèque").check();
  // Choisir le fichier suffit : l'envoi part aussitôt.
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);

  await expect(fileRow(page, "Clip gardé")).toBeVisible();
  // L'onglet « Mon compte » le montre déjà.
  await openTab(page, "Mon compte");
  await expect(page.locator("#panel-account")).toContainText("Clip gardé");

  await page.goto("/library");
  await expect(page.locator(".cloud-section .row")).toContainText(["Clip gardé"]);
});

test("renommer puis supprimer un élément de la médiathèque : il disparaît aussi du salon, chez tout le monde", async ({
  page,
  browser,
}) => {
  await signedUp(page, "Kim");
  const title = await uploadToLibrary(page);
  page.once("dialog", (dialog) => dialog.accept("À retirer"));
  await page.getByRole("button", { name: `Renommer ${title}` }).click();
  await expect(page.locator(".cloud-section .row")).toContainText(["À retirer"]);

  const code = await createRoom(page, "Kim");
  await addFromLibrary(page, "À retirer");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await expect(fileRow(sam, "À retirer")).toBeVisible();

  const library = await page.context().newPage();
  await library.goto("/library");
  library.on("dialog", (dialog) => dialog.accept());
  await library.getByRole("button", { name: "Supprimer « À retirer » de ma bibliothèque" }).click();
  await expect(library.getByText("« À retirer » a été supprimé.")).toBeVisible();

  await expect(fileRow(sam, "À retirer")).toHaveCount(0);
});

test("fichier local mémorisé : ajouté au salon, chacun choisit sa copie, puis lecture", async ({ page }) => {
  await signedUp(page, "Ana");
  await page.goto("/library");
  await page.getByLabel("Mémoriser un fichier local").setInputFiles(CLIP);
  await expect(page.getByText("« clip » est dans votre bibliothèque (fichier local).")).toBeVisible();
  await expect(page.locator(".local-section .row")).toContainText(["clip"]);

  await createRoom(page, "Ana");
  await addFromLibrary(page, "clip");
  await fileRow(page, "clip").locator(".row.file").click();

  // Le navigateur ne donne pas le chemin du fichier : on le choisit de nouveau.
  await page.locator("app-sync-player .local-pick input[type=file]").setInputFiles(CLIP);
  await waitForPlayer(page);
  expect(await page.evaluate(() => document.querySelector("app-sync-player video").currentSrc)).toMatch(/^blob:/);
});

test("téléphone 320 px : la page « Ma médiathèque » ne déborde pas", async ({ browser }) => {
  const phone = await newPerson(browser, { viewport: { width: 320, height: 640 } });
  await signedUp(phone, "Eva");
  await uploadToLibrary(phone);

  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
