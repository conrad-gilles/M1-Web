import { expect, test } from "@playwright/test";
import { PASSWORD, accountMenu, accountMenuItem, createRoom, fillLogin, joinRoom, newPerson, register, signInLink, uniqueUsername, waitForPlayer } from "../tests/helpers.js";
import { group, named, playerInfo, titleOf, treeRow, treeRowButton, uploadFile } from "./support.js";

/*
 * Tests de fumée sur Firefox et WebKit (Safari) : l'essentiel doit marcher
 * partout. La lecture dépend des codecs de chaque navigateur : Firefox lit
 * MP3 et WebM (avec l'image) ; WebKit est vérifié pour l'interface, la
 * discussion et les comptes. Ogg/Theora n'a d'image ni dans Chromium ni dans
 * le Firefox de test (voir formats-upload.spec.js).
 */

const chat = (page) => page.locator("app-chat");
const participants = (page) => page.locator(".participants li");

test("accueil, création et entrée dans un salon, discussion en temps réel entre deux navigateurs", async ({ page, browser }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Créer un salon" })).toBeVisible();
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await expect(participants(page)).toHaveCount(2);

  await chat(sam).getByRole("textbox", { name: "Message à envoyer au salon" }).fill("Salut depuis un autre navigateur");
  await chat(sam).getByRole("textbox", { name: "Message à envoyer au salon" }).press("Enter");
  await expect(chat(page).locator(".messages li:not(.empty)").last()).toContainText("Salut depuis un autre navigateur");
});

test("envoi d'un fichier : visible par l'autre participant, avec un lecteur pour son type", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const entry = named("tone.mp3");
  await uploadFile(page, entry);
  await expect(treeRow(sam, titleOf(entry))).toBeVisible();
  await treeRowButton(sam, titleOf(entry)).click();
  await waitForPlayer(page);
  expect((await playerInfo(sam)).tag).toBe("audio");
});

test("compte : création, déconnexion, connexion, pastille et nom dans l'en-tête", async ({ page }) => {
  const username = uniqueUsername("Smoke");
  await register(page, username);
  await expect(accountMenu(page)).toContainText(username);
  await accountMenuItem(page, "Se déconnecter");
  await expect(signInLink(page)).toBeVisible();
  await signInLink(page).click();
  await fillLogin(page, username, PASSWORD);
  await expect(accountMenu(page)).toContainText(username);
});

test("changement de langue et de thème", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create a room" })).toBeVisible();
  await page.getByRole("button", { name: "Dark mode" }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
});

test("lecture sous Firefox : MP3 et WebM (avec image) lus par deux participants", async ({ page, browser, browserName }) => {
  test.skip(browserName !== "firefox", "codecs propres à Firefox");
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  for (const file of ["tone.mp3", "clip-vp8-vorbis.webm"]) {
    const entry = group("audio", "video").find((item) => item.file === file);
    await uploadFile(page, entry, { title: file });
    await treeRowButton(sam, file).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await expect.poll(async () => (await playerInfo(sam)).time, { timeout: 30_000 }).toBeGreaterThan(0.5);
    const info = await playerInfo(sam);
    // Le conteneur n'a pas de carte son : Firefox le signale (« OnMediaSinkAudioError ») sans arrêter la lecture.
    if (info.error) expect(info.error.message).toMatch(/AudioError/);
    if (entry.kind === "video") expect(info.width, `${file} : l'image est décodée`).toBeGreaterThan(0);
  }
});
