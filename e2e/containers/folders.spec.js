import path from "node:path";
import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, newPerson, uploadCard, waitForPlayer } from "../tests/helpers.js";
import { FILES_DIR, playerInfo, treeRow, treeRowButton } from "./support.js";

/*
 * Envoi d'un dossier entier (« dossier-serie » : deux saisons, un MP3 et deux
 * fichiers qui ne sont pas des médias, à ignorer), rangé en arborescence.
 */

const SERIES = path.join(FILES_DIR, "dossier-serie");
const folderInput = (page) => uploadCard(page).locator("input[webkitdirectory]");
const branch = (page, name) => page.locator(`.tree-card li[role="treeitem"]:has(> .row.branch:has-text("${name}"))`);

test("dossier envoyé : médias rangés par dossier ; un audio d'un format refusé est signalé ; les fichiers qui ne sont pas des médias sont écartés sans bruit", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const card = uploadCard(page);
  // Chaque envoi est retardé : le résumé (avec la liste des fichiers ignorés) reste visible pendant l'envoi.
  await page.route("**/api/media", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });

  await folderInput(page).setInputFiles(SERIES);
  await expect(card).toContainText("Ignorés (format non accepté)");
  await expect(card).toContainText("bonus.flac");
  // Un LISEZMOI.txt ou un Thumbs.db n'est pas un média : il est simplement écarté, sans message.
  await expect(card).not.toContainText("LISEZMOI.txt");
  await expect(card).not.toContainText("Thumbs.db");
  await expect(card.getByText(/Dossier « dossier-serie » : 4 fichier\(s\) ajouté\(s\) au salon/)).toBeVisible({ timeout: 60_000 });

  for (const person of [page, sam]) {
    await expect(branch(person, "dossier-serie").first()).toBeVisible();
    await expect(treeRow(person, "ep01.mp4")).toHaveCount(2);
    await expect(treeRow(person, "ep02.mp4")).toHaveCount(1);
    await expect(treeRow(person, "bande-son.mp3")).toHaveCount(1);
  }
});

test("un fichier du dossier se lit pour tous, et se télécharge sous son nom d'origine", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await folderInput(page).setInputFiles(SERIES);
  await expect(uploadCard(page).getByText(/4 fichier\(s\) ajouté\(s\) au salon/)).toBeVisible({ timeout: 60_000 });

  await treeRowButton(sam, "bande-son.mp3").click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  expect((await playerInfo(sam)).tag).toBe("audio");

  const [download] = await Promise.all([sam.waitForEvent("download"), treeRow(sam, "bande-son.mp3").locator("button.download").click()]);
  expect(download.suggestedFilename()).toBe("bande-son.mp3");
});

test("dossier sans aucun média (que des images) : rien n'est envoyé ni ajouté au salon", async ({ page }) => {
  const sent = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/media") && sent.push(request.url()));
  await createRoom(page, "Alex");
  await folderInput(page).setInputFiles(path.join(FILES_DIR, "chat"));
  // Un message clair (et non « 0 fichier(s) ») : il n'y a rien à envoyer dans ce dossier.
  await expect(uploadCard(page).getByRole("alert")).toContainText("Ce dossier ne contient aucun fichier audio ou vidéo.");
  await expect(uploadCard(page)).not.toContainText("0 fichier(s)");
  await page.waitForTimeout(1500);
  expect(sent).toEqual([]);
  await expect(page.locator(".tree-card .file-row")).toHaveCount(0);
});
