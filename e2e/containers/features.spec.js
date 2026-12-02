import fs from "node:fs";
import { expect, request, test } from "@playwright/test";
import { accountMenu, createRoom, gap, joinError, joinRoom, newPerson, player, playButton, register, seekTo, tryToJoin, uniqueUsername, waitForPlayer, waitForPlaying } from "../tests/helpers.js";
import { named, pathOf, treeRowButton, uploadFile } from "./support.js";

/*
 * Fonctions que les autres fichiers ne touchent pas : salon complet, règles du
 * champ de discussion, raccourcis J / L / M et barre de temps, fin d'un média,
 * recherche et pagination de la médiathèque.
 */

const chat = (page) => page.locator("app-chat");
const field = (page) => chat(page).getByRole("textbox", { name: "Message à envoyer au salon" });
const messages = (page) => chat(page).locator(".messages li:not(.empty)");

test("salon complet (10 participants) : un onzième est refusé avec un message, l'accueil reste utilisable", async ({ page }) => {
  const apiURL = process.env.E2E_API_URL ?? "http://app:3000"; // depuis Node : le nom du conteneur
  const code = await createRoom(page, "Hôte");
  // Neuf autres participants entrent par l'API (chacun avec sa propre session).
  for (let i = 1; i < 10; i += 1) {
    const api = await request.newContext({ baseURL: apiURL });
    const response = await api.post(`/api/rooms/${code}/join`, { data: { name: `Invité ${i}` } });
    expect(response.status(), `invité ${i}`).toBe(200);
    await api.dispose();
  }

  const late = await newPerson(page.context().browser());
  await tryToJoin(late, code, "Onzième");
  await expect(joinError(late)).toContainText("Salon complet");
  expect(late.url()).not.toContain("/rooms/");
  // Le formulaire reste utilisable : on peut créer son propre salon.
  await late.getByRole("article").filter({ hasText: "Créer un salon" }).getByLabel("Votre nom").fill("Onzième");
  await late.getByRole("button", { name: "Créer un salon" }).click();
  await late.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
});

test.describe("champ de discussion", () => {
  test("message vide ou fait d'espaces : le bouton reste inactif et rien n'est envoyé", async ({ page }) => {
    await createRoom(page, "Alex");
    const send = chat(page).getByRole("button", { name: "Envoyer", exact: true });
    await expect(send).toBeDisabled();
    await field(page).fill("     ");
    await expect(send).toBeDisabled();
    await field(page).press("Enter");
    await expect(messages(page)).toHaveCount(0);
    await field(page).fill("  bonjour  ");
    await expect(send).toBeEnabled();
  });

  test("500 caractères passent ; au-delà, le champ coupe ; accents, émojis et caractères spéciaux sont conservés", async ({ page, browser }) => {
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");

    const long = "é".repeat(500);
    await field(page).fill(long + "ZZZ");
    expect(await field(page).inputValue()).toHaveLength(500);
    await field(page).press("Enter");
    await expect(messages(sam).last()).toContainText(long);

    const odd = "Ça va ? 👍🏽 日本語 <script>alert(1)</script> & \"guillemets\" 'apostrophes'";
    await field(sam).fill(odd);
    await field(sam).press("Enter");
    await expect(messages(page).last()).toContainText(odd);
    await expect(field(sam)).toHaveValue("");
    expect(await page.locator("app-chat script").count()).toBe(0);
  });

  test("anti-spam : 5 messages en 5 s, le sixième est refusé avec un message, puis on peut de nouveau écrire", async ({ page, browser }) => {
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");
    for (let i = 1; i <= 5; i += 1) {
      await field(page).fill(`message ${i}`);
      await field(page).press("Enter");
      await expect(field(page)).toHaveValue("");
    }
    await field(page).fill("message 6");
    await field(page).press("Enter");
    await expect(chat(page).getByRole("alert")).toContainText("Trop de messages, patientez un instant");
    await expect(field(page)).toHaveValue("message 6"); // le texte n'est pas perdu
    await expect(messages(sam)).toHaveCount(5);
    const texts = await messages(sam).allInnerTexts();
    texts.forEach((text, index) => expect(text).toContain(`message ${index + 1}`));

    await page.waitForTimeout(5500);
    await field(page).press("Enter");
    await expect(messages(sam)).toHaveCount(6);
    await expect(chat(page).getByRole("alert")).toHaveCount(0);
  });
});

test.describe("lecteur : raccourcis et barre de temps", () => {
  test("J et L sautent de 10 s, M coupe le son de celui qui l'utilise seulement, la barre de temps déplace tout le salon", async ({ page, browser }) => {
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");
    await uploadFile(page, named("long-music-8min.wav"), { timeout: 120_000 });
    await treeRowButton(sam, "long-music-8min").click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);

    await page.locator("app-chat").getByRole("textbox").blur();
    await page.keyboard.press("l");
    await expect.poll(async () => (await player(sam)).time, { timeout: 15_000 }).toBeGreaterThan(9);
    await expect.poll(() => gap(page, sam), { timeout: 15_000 }).toBeLessThan(1);

    await page.keyboard.press("j");
    await expect.poll(async () => (await player(page)).time, { timeout: 15_000 }).toBeLessThan(8);

    const muted = (p) => p.evaluate(() => document.querySelector("audio, video").muted || document.querySelector("audio, video").volume === 0);
    await page.keyboard.press("m");
    await expect.poll(() => muted(page)).toBe(true);
    expect(await muted(sam), "le son des autres n'est pas touché").toBe(false);
    await page.keyboard.press("m");
    await expect.poll(() => muted(page)).toBe(false);

    await seekTo(sam, 300);
    await expect.poll(async () => (await player(page)).time, { timeout: 15_000 }).toBeGreaterThan(299);
    await expect.poll(() => gap(page, sam), { timeout: 15_000 }).toBeLessThan(1);
  });

  test("les raccourcis ne se déclenchent pas pendant la saisie d'un message", async ({ page }) => {
    await createRoom(page, "Alex");
    await uploadFile(page, named("clip-h264-aac.mp4"));
    await treeRowButton(page, "clip-h264-aac").click();
    await waitForPlayer(page);
    await field(page).click();
    await page.keyboard.type("mlkjf  ");
    expect(await field(page).inputValue()).toBe("mlkjf  ");
    expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
  });
});

test("fin d'un média : les deux lecteurs s'arrêtent à la fin, puis on peut relire depuis le début", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await uploadFile(page, named("clip-h264-aac.mp4"));
  await treeRowButton(sam, "clip-h264-aac").click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  await waitForPlaying(page, sam);

  await seekTo(page, 5);
  for (const person of [page, sam]) await expect.poll(async () => (await player(person)).paused, { timeout: 30_000 }).toBe(true);
  for (const person of [page, sam]) expect((await player(person)).time).toBeGreaterThan(5);
  await expect(playButton(page)).toBeVisible();

  // Relire : le bouton relance la lecture pour tout le salon.
  await playButton(page).click();
  for (const person of [page, sam]) await expect.poll(async () => (await player(person)).paused, { timeout: 20_000 }).toBe(false);
  await expect.poll(() => gap(page, sam), { timeout: 15_000 }).toBeLessThan(1);
});

test("médiathèque : recherche, pagination au-delà de 10 éléments, retour à la première page", async ({ page }) => {
  await register(page, uniqueUsername("Pages"));
  await expect(accountMenu(page)).toBeVisible();
  const mp3 = fs.readFileSync(pathOf(named("tone.mp3")));
  for (let i = 1; i <= 12; i += 1) {
    const name = `${i % 2 === 0 ? "pair" : "impair"}-${String(i).padStart(2, "0")}.mp3`;
    const response = await page.request.post("/api/library", { multipart: { file: { name, mimeType: "audio/mpeg", buffer: mp3 } } });
    expect(response.status(), name).toBe(201);
  }
  await page.goto("/library");
  const rows = page.locator(".cloud-section .row");
  await expect(rows).toHaveCount(10);
  const pager = page.getByRole("navigation", { name: "Navigation entre les pages des médias" });
  await expect(pager).toContainText("1 / 2");
  await pager.getByRole("button", { name: "Suivant" }).click();
  await expect(rows).toHaveCount(2);
  await expect(pager).toContainText("2 / 2");
  await expect(pager.getByRole("button", { name: "Suivant" })).toBeDisabled();
  await pager.getByRole("button", { name: "Précédent" }).click();
  await expect(rows).toHaveCount(10);

  // La recherche porte sur toute la médiathèque, pas seulement la page affichée.
  await page.getByRole("searchbox").fill("impair");
  await expect(rows).toHaveCount(6);
  await page.getByRole("searchbox").fill("pair-12");
  await expect(rows).toHaveCount(1);
  await expect(pager).toHaveCount(0);
  await page.getByRole("searchbox").fill("introuvable-xyz");
  await expect(rows).toHaveCount(0);
  await page.getByRole("searchbox").fill("");
  await expect(rows).toHaveCount(10);
});
