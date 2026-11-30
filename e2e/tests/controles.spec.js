import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createRoom,
  gap,
  joinRoom,
  newPerson,
  player,
  uploadCard,
  waitForPlayer,
  waitForPlaying,
} from "./helpers.js";

/*
 * Contrôles du lecteur : un seul jeu, le nôtre (pas les contrôles natifs du
 * navigateur), aussi en plein écran. Clic sur l'image, clavier, touche
 * multimédia : tout le salon suit, sans boucle d'écho. Les clics sont de vrais
 * clics de souris.
 */
const CLIP = path.resolve(import.meta.dirname, "../fixtures/clip.mp4");

async function roomWithVideo(page, browser) {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const card = uploadCard(page);
  await card.getByRole("textbox", { name: "Titre" }).fill("Clip");
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(CLIP);
  await card.getByRole("button", { name: "Envoyer" }).click();
  await expect(sam.locator(".media-card", { hasText: "Clip" })).toBeVisible();
  await sam.locator(".media-card", { hasText: "Clip" }).locator(".media-actions button", { hasText: "▶" }).click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  // Le média choisi démarre tout seul, dès que les deux l'ont chargé.
  await waitForPlaying(page, sam);
  return { alex: page, sam };
}

/** Clic au milieu de l'image (elle doit être visible à l'écran). */
async function clickImage(page) {
  const video = page.locator("app-sync-player video");
  await video.scrollIntoViewIfNeeded();
  const box = await video.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Relève l'état des deux lecteurs pendant `ms` : il ne doit pas osciller. */
async function watch(alex, sam, ms) {
  const samples = [];
  for (let elapsed = 0; elapsed < ms; elapsed += 250) {
    samples.push(await Promise.all([player(alex), player(sam)]));
    await alex.waitForTimeout(250);
  }
  return samples;
}

test("pas de contrôles natifs : clic sur l'image (pause, lecture), tout le salon suit, sans écho", async ({
  page,
  browser,
}) => {
  const { alex, sam } = await roomWithVideo(page, browser);
  expect(await alex.locator("app-sync-player video").getAttribute("controls")).toBeNull();
  await expect(alex.locator("app-sync-player .controls .main")).toBeVisible();

  // Clic sur l'image : pause pour tout le salon…
  await clickImage(alex);
  await expect.poll(async () => (await player(sam)).paused).toBe(true);
  await expect(sam.getByText("Alex a mis en pause")).toBeVisible();
  // … et ça tient : aucune relance ni aucun saut ne revient en écho.
  const samples = await watch(alex, sam, 3000);
  for (const [a, s] of samples) {
    expect(a.paused && s.paused).toBe(true);
    expect(Math.abs(a.time - s.time)).toBeLessThan(0.1);
  }

  // Nouveau clic : lecture pour tout le salon.
  await clickImage(alex);
  await expect.poll(async () => (await player(sam)).paused).toBe(false);
  await expect(sam.getByText("Alex a lancé la lecture")).toBeVisible();
  expect(await gap(alex, sam)).toBeLessThan(0.5);
});

test("au clavier, n'importe où sur la page : espace pour pause / lecture, flèche gauche −5 s", async ({ page, browser }) => {
  const { alex, sam } = await roomWithVideo(page, browser);
  // Pas besoin de cliquer sur la vidéo : le focus est sur la page.
  await alex.locator(".room-bar h1.code").click();

  await alex.keyboard.press("Space");
  await expect.poll(async () => (await player(sam)).paused).toBe(true);
  await alex.waitForTimeout(500);
  expect(await gap(alex, sam)).toBeLessThan(0.1);

  // Flèche gauche depuis ~1 s : retour au début (le clip dure 8 s).
  await alex.keyboard.press("ArrowLeft");
  await expect.poll(async () => (await player(sam)).time).toBeLessThan(0.2);

  await alex.keyboard.press("Space");
  await expect.poll(async () => (await player(sam)).paused).toBe(false);
  expect(await gap(alex, sam)).toBeLessThan(0.5);
});

test("flèches haut / bas : volume de chacun, sans toucher celui des autres", async ({ page, browser }) => {
  const { alex, sam } = await roomWithVideo(page, browser);
  const volume = (who) => who.evaluate(() => document.querySelector("app-sync-player video").volume);
  await alex.locator(".room-bar h1.code").click(); // hors des champs de saisie

  await alex.keyboard.press("ArrowDown");
  await alex.keyboard.press("ArrowDown");
  await expect.poll(() => volume(alex)).toBeCloseTo(0.9, 5);
  expect(await volume(sam)).toBe(1);
  // La page ne défile pas avec les flèches.
  expect(await alex.evaluate(() => window.scrollY)).toBe(0);

  await alex.keyboard.press("ArrowUp");
  await expect.poll(() => volume(alex)).toBeCloseTo(0.95, 5);
});

test("en plein écran : les contrôles restent là et pilotent le salon", async ({ page, browser }) => {
  const { alex, sam } = await roomWithVideo(page, browser);

  await alex.locator("app-sync-player media-fullscreen-button").click();
  await expect.poll(() => alex.evaluate(() => document.fullscreenElement?.classList.contains("stage"))).toBe(true);

  // Même bouton Pause, par-dessus la vidéo.
  const main = alex.locator(".stage .controls .main");
  await expect(main).toBeVisible();
  await main.click();
  await expect.poll(async () => (await player(sam)).paused).toBe(true);

  // Le bouton du plein écran (icône « quitter ») en fait sortir.
  await expect(alex.locator("app-sync-player media-fullscreen-button")).toHaveAttribute("mediaisfullscreen", "");
  await alex.locator("app-sync-player media-fullscreen-button").click();
  await expect.poll(() => alex.evaluate(() => document.fullscreenElement)).toBeNull();
});

test("une pause venue d'ailleurs (touche multimédia, casque) arrête aussi tout le salon", async ({ page, browser }) => {
  const { alex, sam } = await roomWithVideo(page, browser);

  // Comme une touche multimédia : la page n'a reçu aucun clic.
  await alex.evaluate(() => document.querySelector("app-sync-player video").pause());

  await expect.poll(async () => (await player(sam)).paused).toBe(true);
  await alex.waitForTimeout(1500);
  expect((await player(alex)).paused).toBe(true);
  expect(await gap(alex, sam)).toBeLessThan(0.1);
});
