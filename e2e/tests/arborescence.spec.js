import path from "node:path";
import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, newPerson, openTab, uploadSong } from "./helpers.js";

/*
 * Arborescence des fichiers : une branche par participant, avec ce qu'il a
 * ajouté au salon (envoi, fichier local, partage direct). Un clic sur un
 * fichier le lance pour tout le salon.
 */
const CLIP = path.resolve(import.meta.dirname, "../fixtures/clip.mp4");
const branch = (page, name) =>
  page.locator("app-media-tree li[role=treeitem]", { has: page.locator(".row.user .label", { hasText: name }) }).first();

test("chacun sa branche, ses fichiers ; un clic lance le fichier pour tout le salon", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  // Alex envoie un morceau ; Sam ajoute un fichier local.
  await uploadSong(page, "Morceau d'Alex");
  await openTab(sam, "Fichier local");
  const local = sam.locator("app-local-media");
  await local.getByRole("textbox", { name: "Titre" }).fill("Film de Sam");
  await local.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);

  // Chez Sam : sa branche d'abord (« vous »), puis celle d'Alex.
  const tree = sam.locator("app-media-tree");
  await expect(tree.locator(".row.user .label")).toHaveText([/Sam\s*\(vous\)/, /^\s*Alex\s*$/]);
  await expect(branch(sam, "Sam").locator(".row.file")).toContainText("Film de Sam");
  await expect(branch(sam, "Sam").locator(".row.file")).toContainText("local");
  await expect(branch(sam, "Alex").locator(".row.file")).toContainText("Morceau d'Alex");
  await expect(branch(sam, "Alex").locator(".row.file")).toContainText("envoyé");

  // Sam lance le morceau d'Alex depuis l'arborescence : il passe dans le lecteur de tous.
  await branch(sam, "Alex").locator(".row.file").click();
  for (const person of [page, sam]) {
    await expect(person.locator("app-sync-player .now-playing")).toContainText("Morceau d'Alex");
  }
  await expect(branch(page, "Alex").locator(".row.file")).toHaveClass(/active/);

  // Recherche.
  await tree.locator("input.search").fill("film");
  await expect(tree.locator(".row.file")).toHaveText([/Film de Sam/]);
});
