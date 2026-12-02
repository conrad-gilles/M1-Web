import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, newPerson, waitForPlayer } from "../tests/helpers.js";
import { group, named, pathOf, playerInfo, titleOf, treeRow, treeRowButton, uploadFile, uploadInput } from "./support.js";

/*
 * Ce que l'application refuse, et ce qu'elle fait d'un fichier qui a l'air
 * valide mais ne l'est pas. Un refus doit être clair, immédiat, et ne rien
 * envoyer au serveur ; un faux média ne doit jamais bloquer le salon.
 */

const refused = group("unsupported", "not-media").filter((entry) => entry.expect === "reject");

for (const entry of refused) {
  test(`${entry.file} : refusé dans le formulaire, avec une explication, sans rien envoyer`, async ({ page }) => {
    const sent = [];
    page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/media") && sent.push(request.url()));
    await createRoom(page, "Alex");

    await uploadInput(page).setInputFiles(pathOf(entry));

    await expect(page.locator("#file-error")).toContainText("Format non supporté");
    await expect(page.locator("#file-error")).toContainText("MP3, WAV, OGG, M4A");
    await expect(page.locator(".tree-card .file-row")).toHaveCount(0);
    expect(sent).toEqual([]);
  });
}

test("après un refus, un fichier valide s'envoie normalement et l'erreur disparaît", async ({ page }) => {
  await createRoom(page, "Alex");
  await uploadInput(page).setInputFiles(pathOf(named("notes.txt")));
  await expect(page.locator("#file-error")).toBeVisible();

  await uploadFile(page, named("tone.mp3"));
  await expect(page.locator("#file-error")).toHaveCount(0);
});

const broken = group("broken", "undecodable");
for (const entry of broken) {
  test(`${entry.file} : accepté par le serveur (le type est bon) mais illisible → le salon ne se bloque pas, un média valide marche ensuite`, async ({
    page,
    browser,
  }) => {
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");

    await uploadFile(page, entry);
    await treeRowButton(sam, titleOf(entry)).click();

    // Le lecteur ne lit pas : erreur du média, ou jamais prêt. Jamais « en lecture » avec une image.
    await expect
      .poll(
        async () => {
          const info = await playerInfo(sam);
          return info === null || info.error !== null || info.ready === 0 || info.duration === 0 || Number.isNaN(info.duration);
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    const info = await playerInfo(sam);
    expect(info?.time ?? 0).toBeLessThan(1);

    // Le salon reste utilisable : on charge un vrai fichier et tout le monde le lit.
    const good = named("tone.mp3");
    await uploadFile(page, good);
    await treeRowButton(sam, titleOf(good)).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await expect.poll(async () => (await playerInfo(sam))?.time ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
    expect((await playerInfo(sam)).error).toBeNull();
  });
}

test("supprimer un média défectueux : il disparaît de l'arborescence chez tout le monde", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const entry = named("corrupt.mp4");
  await uploadFile(page, entry);
  await expect(treeRow(sam, titleOf(entry))).toBeVisible();

  page.on("dialog", (dialog) => dialog.accept());
  await treeRow(page, titleOf(entry)).locator("button.delete, button[aria-label^='Supprimer']").first().click();
  await expect(treeRow(page, titleOf(entry))).toHaveCount(0);
  await expect(treeRow(sam, titleOf(entry))).toHaveCount(0);
});
