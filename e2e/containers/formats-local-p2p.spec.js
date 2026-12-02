import { expect, test } from "@playwright/test";
import { createRoom, gap, joinRoom, newPerson, openTab, playButton, player, waitForPlayer } from "../tests/helpers.js";
import { named, pathOf, playerInfo, titleOf, treeRow, treeRowButton } from "./support.js";

/*
 * Fichiers locaux (chacun lit sa copie, rien n'est envoyé) et partage direct
 * P2P, avec plusieurs formats : MP3, WAV, OGG, M4A, MP4, WebM, OGV.
 */

const FORMATS = ["tone.mp3", "tone.wav", "tone.ogg", "tone.m4a", "clip-h264-aac.mp4", "clip-vp8-vorbis.webm", "clip-theora-vorbis.ogv"];
const noUpload = (page) => {
  const uploads = [];
  page.on("request", (request) => {
    const multipart = (request.headers()["content-type"] ?? "").startsWith("multipart/");
    if (multipart || request.url().endsWith("/api/media")) uploads.push(request.url());
  });
  return uploads;
};
const mediaPlayer = (page) => page.locator("app-sync-player audio, app-sync-player video");
const ready = (page) =>
  page.waitForFunction(() => (document.querySelector("app-sync-player audio, app-sync-player video")?.readyState ?? 0) >= 1, null, { timeout: 30_000 });

for (const file of FORMATS) {
  const entry = named(file);

  test(`fichier local ${file} : durée lue par le navigateur, chacun sa copie, lecture synchronisée, rien d'envoyé`, async ({ page, browser }) => {
    const uploads = noUpload(page);
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    uploads.push(...noUpload(sam));
    await joinRoom(sam, code, "Sam");
    const title = titleOf(entry);

    await openTab(page, "Fichier local");
    const card = page.locator("app-local-media");
    await card.getByRole("textbox", { name: "Titre" }).fill(title);
    await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(entry));
    await expect(card.getByText("chacun lira sa propre copie")).toBeVisible();

    await expect(treeRow(sam, title).locator(".tag.local")).toBeVisible();
    await treeRowButton(sam, title).click();
    await ready(page);
    const picker = sam.locator("app-sync-player .local-pick");
    await expect(picker).toContainText(`Choisissez votre copie de « ${title} »`);
    await picker.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(entry));
    await ready(sam);

    expect((await playerInfo(sam)).src).toMatch(/^blob:/);
    await playButton(sam).click();
    await expect.poll(async () => (await player(page)).time).toBeGreaterThan(1.5);
    expect((await player(sam)).paused).toBe(false);
    await expect.poll(() => gap(page, sam), { timeout: 10_000 }).toBeLessThan(0.7);
    expect(uploads).toEqual([]);
  });
}

test("fichier local : une copie de durée différente est refusée avec la durée attendue ; une autre de même durée est acceptée", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await openTab(page, "Fichier local");
  const card = page.locator("app-local-media");
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(named("tone.mp3")));
  await expect(card.getByText("chacun lira sa propre copie")).toBeVisible();

  await treeRowButton(sam, "tone").click();
  const picker = sam.locator("app-sync-player .local-pick");
  await picker.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(named("clip-h264-720p.mp4")));
  await expect(picker.getByRole("alert")).toContainText("celui du salon 0:06");
  await expect(mediaPlayer(sam)).toHaveCount(0);
  // Un autre format, même durée (6 s) : accepté (seule la durée compte).
  await picker.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(named("tone.wav")));
  await ready(sam);
  await expect(picker).toHaveCount(0);
});

test("fichier local illisible (faux MP3) : le navigateur le dit, rien n'est ajouté au salon", async ({ page }) => {
  await createRoom(page, "Alex");
  await openTab(page, "Fichier local");
  const card = page.locator("app-local-media");
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(named("fake.mp3")));
  await expect(card.getByRole("alert")).toContainText("Votre navigateur ne sait pas lire ce fichier");
  await expect(page.locator(".tree-card .file-row")).toHaveCount(0);
});

for (const file of ["tone.mp3", "clip-h264-aac.mp4", "clip-vp8-vorbis.webm"]) {
  const entry = named(file);
  test(`partage direct (P2P) ${file} : Sam reçoit le fichier d'Alex par WebRTC, lecture synchronisée, rien d'envoyé`, async ({ page, browser }) => {
    const uploads = noUpload(page);
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    uploads.push(...noUpload(sam));
    await joinRoom(sam, code, "Sam");
    const title = titleOf(entry);

    await openTab(page, "En direct (P2P)");
    const card = page.locator("app-p2p-share");
    await card.getByRole("textbox", { name: "Titre" }).fill(title);
    await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(pathOf(entry));
    await expect(card.getByText("est partagé en direct depuis votre appareil")).toBeVisible();

    await expect(treeRow(sam, title).locator(".tag.p2p")).toBeVisible();
    await treeRowButton(sam, title).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await expect.poll(async () => (await player(sam)).time, { timeout: 60_000 }).toBeGreaterThan(1);
    expect((await playerInfo(sam)).src).toContain("/p2p-stream/");
    expect((await playerInfo(sam)).error).toBeNull();
    await expect.poll(() => gap(page, sam), { timeout: 20_000 }).toBeLessThan(1);
    expect(uploads).toEqual([]);
  });
}
