import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { createRoom, gap, joinRoom, newPerson, uploadCard, waitForPlayer, waitForPlaying } from "../tests/helpers.js";
import { REAL_FILES, group, named, pathOf, playerInfo, titleOf, treeRow, treeRowButton, uploadFile, uploadInput } from "./support.js";

/*
 * MOV, AVI, MKV et OGV (Theora) sont convertis en MP4 DANS LE NAVIGATEUR (ffmpeg.wasm) avant
 * l'envoi. Chaque variante : codecs recopiés ou réencodés, deux pistes audio,
 * sous-titres, puis lecture chez un autre participant. Les vrais fichiers
 * téléchargés à la main sont aussi essayés s'ils sont dans TestFiles.
 */

const CONVERSION = 240_000;
// Un OGV est en Theora, que Chromium ne décode plus : il est converti comme un MKV.
const convertible = [...group("convert"), group("video").find((item) => item.file === "clip-theora-vorbis.ogv")];

for (const entry of convertible) {
  test(`${entry.file} : converti en MP4 dans le navigateur, envoyé, lu par l'autre participant`, async ({ page, browser }) => {
    test.setTimeout(360_000);
    const uploads = [];
    page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/media") && uploads.push(request));
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");
    const title = titleOf(entry);

    await uploadCard(page).getByRole("textbox", { name: "Titre" }).fill(title);
    await uploadInput(page).setInputFiles(pathOf(entry));
    await expect(page.locator(".message.loading")).toContainText("Conversion de la vidéo en MP4");
    await expect(treeRow(page, title)).toBeVisible({ timeout: CONVERSION });

    // Le serveur n'a reçu qu'un seul envoi : un MP4, jamais le MKV, MOV ou AVI d'origine.
    expect(uploads).toHaveLength(1);
    await expect(treeRow(sam, title)).toContainText("MP4");

    await treeRowButton(sam, title).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);
    for (const person of [page, sam]) {
      const info = await playerInfo(person);
      expect(info.tag).toBe("video");
      expect(info.error).toBeNull();
      expect(info.width).toBeGreaterThan(0);
      expect(info.duration).toBeGreaterThan(entry.duration - 1);
      expect(info.duration).toBeLessThan(entry.duration + 1);
    }
    await expect.poll(() => gap(page, sam), { timeout: 15_000 }).toBeLessThan(1);
  });
}

test("conversion d'un fichier qui n'est pas une vidéo (faux .mkv) : message clair, rien n'est envoyé, on peut réessayer", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const sent = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/media") && sent.push(request.url()));
  await createRoom(page, "Alex");
  const fake = testInfo.outputPath("faux.mkv");
  fs.writeFileSync(fake, Buffer.from("ceci n'est pas une vidéo Matroska ".repeat(200)));

  await uploadInput(page).setInputFiles(fake);
  await expect(page.locator(".message.error")).toContainText("Conversion impossible", { timeout: CONVERSION });
  expect(sent).toEqual([]);

  await uploadFile(page, named("tone.mp3"));
});

for (const real of REAL_FILES) {
  test(`fichier réel « ${real.file} » (TestFiles) : ${real.expect === "convert" ? "converti puis lu" : "envoyé et lu"} par deux participants`, async ({
    page,
    browser,
  }) => {
    test.skip(!fs.existsSync(pathOf(real.file)), "fichier absent de TestFiles");
    test.setTimeout(600_000);
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");
    const title = "Fichier réel";

    await uploadCard(page).getByRole("textbox", { name: "Titre" }).fill(title);
    await uploadInput(page).setInputFiles(pathOf(real.file));
    await expect(treeRow(page, title)).toBeVisible({ timeout: 480_000 });

    await treeRowButton(sam, title).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);
    for (const person of [page, sam]) {
      const info = await playerInfo(person);
      expect(info.error).toBeNull();
      expect(info.duration).toBeGreaterThan(1);
      expect(info.width).toBeGreaterThan(0);
    }
    await expect.poll(() => gap(page, sam), { timeout: 20_000 }).toBeLessThan(1);
  });
}
