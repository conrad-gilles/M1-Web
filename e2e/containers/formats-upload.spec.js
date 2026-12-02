import { expect, test } from "@playwright/test";
import { createRoom, gap, joinRoom, newPerson, seekTo, waitForPlayer, waitForPlaying } from "../tests/helpers.js";
import { group, playerInfo, treeRow, treeRowButton, titleOf, uploadFile } from "./support.js";

/*
 * Chaque format que le serveur accepte, par l'interface : envoi par Alex, Sam
 * voit le fichier, le choisit, et les DEUX lecteurs lisent vraiment (le temps
 * avance), au bon type d'élément (<audio> ou <video>), avec la bonne durée et,
 * pour une vidéo, une vraie image. Les fichiers viennent du manifeste
 * (docker/media/manifest.mjs), fabriqués avec FFmpeg dans TestFiles.
 */

// Theora (.ogv) est converti en MP4 dans le navigateur : il est testé dans formats-convert.spec.js.
const playable = group("audio", "video", "names", "folder").filter(
  (entry) => entry.expect === "upload" && entry.kind && !entry.file.startsWith("dossier-serie/") && !entry.file.endsWith(".ogv"),
);

for (const entry of playable) {
  test(`${entry.file} : envoyé, vu par l'autre participant, lu par les deux, synchronisé`, async ({ page, browser }) => {
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");
    const title = titleOf(entry);

    await uploadFile(page, entry);
    await expect(treeRow(sam, title)).toBeVisible();
    await treeRowButton(sam, title).click();

    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);

    for (const person of [page, sam]) {
      const info = await playerInfo(person);
      expect(info.tag).toBe(entry.kind === "audio" ? "audio" : "video");
      expect(info.error, JSON.stringify(info.error)).toBeNull();
      expect(info.duration).toBeGreaterThan(entry.duration - 0.8);
      expect(info.duration).toBeLessThan(entry.duration + 0.8);
      if (entry.kind === "video") {
        expect(info.width).toBeGreaterThan(0);
        expect(info.height).toBeGreaterThan(0);
      }
    }
    await expect.poll(() => gap(page, sam), { timeout: 15_000 }).toBeLessThan(1);
  });
}

test("vidéo en portrait : l'image reste entière, le lecteur ne déborde pas de l'écran", async ({ page }) => {
  await createRoom(page, "Alex");
  const entry = group("video").find((item) => item.file === "clip-h264-portrait.mp4");
  await uploadFile(page, entry);
  await treeRowButton(page, titleOf(entry)).click();
  await waitForPlayer(page);
  const info = await playerInfo(page);
  expect([info.width, info.height]).toEqual([180, 320]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await page.locator("app-sync-player video").boundingBox();
  const viewport = page.viewportSize();
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
});

test("passer d'un format à un autre dans le même salon : le lecteur change de type chez tout le monde", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const order = ["tone.ogg", "clip-vp8-vorbis.webm", "tone.wav", "clip-vp9-opus.webm", "tone.m4a"];
  // Titres distincts (« tone.ogg », « tone.wav »…) : sinon « tone » désignerait plusieurs lignes.
  for (const file of order) await uploadFile(page, group("audio", "video").find((item) => item.file === file), { title: file });

  const expected = { "tone.ogg": "audio", "clip-vp8-vorbis.webm": "video", "tone.wav": "audio", "clip-vp9-opus.webm": "video", "tone.m4a": "audio" };
  for (const file of order) {
    await treeRowButton(sam, file).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await expect.poll(async () => (await playerInfo(page))?.src ?? "").toContain("/api/media/");
    for (const person of [page, sam]) await expect.poll(async () => (await playerInfo(person))?.tag, { timeout: 15_000 }).toBe(expected[file]);
    for (const person of [page, sam]) expect((await playerInfo(person)).error).toBeNull();
  }
});

test("fichiers longs : une vidéo de 35 Mo et un son de 8 minutes, on se déplace loin dans le fichier sans tout télécharger", async ({
  page,
  browser,
}) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  for (const [file, target] of [["big-video-720p-60s.mp4", 50], ["long-music-8min.wav", 420]]) {
    const entry = group("large").find((item) => item.file === file);
    await uploadFile(page, entry, { timeout: 120_000 });
    await treeRowButton(sam, titleOf(entry)).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);

    const downloaded = [];
    sam.on("response", (response) => response.url().includes("/stream") && downloaded.push(response));
    await seekTo(page, target);
    await expect.poll(async () => (await playerInfo(sam)).time, { timeout: 30_000 }).toBeGreaterThan(target - 1);
    await expect.poll(() => gap(page, sam), { timeout: 20_000 }).toBeLessThan(1.5);
    // Le déplacement passe par des requêtes partielles (206), pas par un nouveau téléchargement complet.
    expect(downloaded.some((response) => response.status() === 206)).toBe(true);
  }
});

test("mêmes fichiers, noms exotiques : le titre affiché est celui du fichier, jamais interprété comme du HTML", async ({ page }) => {
  await createRoom(page, "Alex");
  const entry = group("names").find((item) => item.file.includes("quotes"));
  await uploadFile(page, entry, { title: "<b>gras</b> & <i>italique</i>" });
  await expect(treeRow(page, "<b>gras</b> & <i>italique</i>")).toBeVisible();
  await expect(page.locator(".tree-card b")).toHaveCount(0);
});
