import { expect, test } from "@playwright/test";
import {
  PASSWORD,
  accountMenu,
  accountMenuItem,
  createRoom,
  fillLogin,
  gap,
  joinRoom,
  newPerson,
  openRoomMenu,
  openTab,
  playButton,
  player,
  register,
  seekTo,
  signInLink,
  tryToJoin,
  uniqueUsername,
  waitForPlayer,
  waitForPlaying,
} from "../tests/helpers.js";
import { named, pathOf, titleOf, treeRow, treeRowButton, uploadFile } from "./support.js";

/*
 * Parcours complets, comme les vivraient de vraies personnes : de la création
 * du salon à sa fermeture, avec une vraie base MongoDB derrière.
 */

const chat = (page) => page.locator("app-chat");
const bubbles = (page) => chat(page).locator(".messages li:not(.empty)");
const say = async (page, text) => {
  await chat(page).getByRole("textbox", { name: "Message à envoyer au salon" }).fill(text);
  await chat(page).getByRole("textbox", { name: "Message à envoyer au salon" }).press("Enter");
};
const participants = (page) => page.locator(".participants li");

test("soirée film à trois : lien partagé, upload, lecture, pause, déplacement, discussion, départ, fermeture", async ({ page, browser }) => {
  // Alex crée le salon et partage le lien.
  const code = await createRoom(page, "Alex");
  await expect(page.locator(".code")).toHaveText(code);

  // Sam ouvre le lien partagé : l'accueil s'ouvre avec le code prérempli.
  const sam = await newPerson(browser);
  await sam.goto(`/rooms/${code}`);
  await expect(sam.getByLabel("Code du salon")).toHaveValue(code);
  await sam.getByRole("article").filter({ hasText: "Rejoindre un salon" }).getByLabel("Votre nom").fill("Sam");
  await sam.getByRole("button", { name: "Rejoindre le salon" }).click();
  await sam.waitForURL(new RegExp(`/rooms/${code}$`));

  // Lou tape le code lui-même.
  const lou = await newPerson(browser);
  await joinRoom(lou, code, "Lou");
  for (const person of [page, sam, lou]) await expect(participants(person)).toHaveCount(3);

  // Alex envoie la vidéo ; tout le monde la voit, Lou la lance.
  const movie = named("clip-h264-720p.mp4");
  await uploadFile(page, movie, { title: "Notre film" });
  for (const person of [sam, lou]) await expect(treeRow(person, "Notre film")).toBeVisible();
  await treeRowButton(lou, "Notre film").click();
  await Promise.all([page, sam, lou].map(waitForPlayer));
  await waitForPlaying(page, sam, lou);

  // Sam met en pause, Alex déplace tout le monde, Lou relance.
  await playButton(sam).click();
  for (const person of [page, sam, lou]) await expect.poll(async () => (await player(person)).paused).toBe(true);
  await seekTo(page, 6);
  for (const person of [page, sam, lou]) await expect.poll(async () => Math.round((await player(person)).time)).toBe(6);
  await playButton(lou).click();
  await waitForPlaying(page, sam, lou);
  await expect.poll(() => gap(page, lou), { timeout: 15_000 }).toBeLessThan(1);
  await expect.poll(() => gap(page, sam), { timeout: 15_000 }).toBeLessThan(1);

  // Discussion pendant le film.
  await say(sam, "Cette image est superbe");
  await say(lou, "Je suis d'accord 🎬");
  for (const person of [page, sam, lou]) await expect(bubbles(person)).toHaveCount(2);

  // Lou part : les autres le voient partir, le film continue.
  await lou.getByRole("button", { name: "Quitter" }).click();
  await expect(lou).toHaveURL(/\/$/);
  for (const person of [page, sam]) await expect(participants(person)).toHaveCount(2);
  expect((await player(page)).paused).toBe(false);

  // Alex ferme le salon : Sam est ramené à l'accueil, avec un message.
  page.on("dialog", (dialog) => dialog.accept());
  await openRoomMenu(page);
  await page.getByRole("button", { name: "Fermer le salon" }).click();
  await expect(sam).toHaveURL(/closed=1/);
  await expect(sam.getByText("Ce salon a été fermé ou a expiré.")).toBeVisible();
});

test("utilisateur avec compte : médiathèque (envoi, conversion MKV, fichier local, renommer) → salon → invité → déconnexion → retour → suppression", async ({
  page,
  browser,
}) => {
  test.setTimeout(420_000);
  const username = uniqueUsername("Mia");
  await register(page, username);
  await expect(accountMenu(page)).toContainText(username);

  // Médiathèque : trois envois dans le cloud (dont un MKV converti dans le navigateur) et un fichier local.
  await accountMenuItem(page, "Ma médiathèque");
  await expect(page.getByRole("heading", { name: "Ma médiathèque", level: 1 })).toBeVisible();
  for (const file of ["tone.mp3", "clip-h264-aac.mp4", "clip-h264-aac.mkv"]) {
    await page.getByLabel("Envoyer dans le cloud").setInputFiles(pathOf(named(file)));
    await expect(page.getByText(`« ${titleOf({ file })} » est dans votre bibliothèque.`).first()).toBeVisible({ timeout: 240_000 });
  }
  await page.getByLabel("Mémoriser un fichier local").setInputFiles(pathOf(named("tone-opus.ogg")));
  await expect(page.locator(".local-section .row")).toContainText(["tone-opus"]);
  await expect(page.locator(".cloud-section .row")).toHaveCount(3);
  await expect(page.locator(".usage")).toContainText("utilisés sur 2.0 Go");

  // Renommer.
  page.once("dialog", (dialog) => dialog.accept("Ma chanson"));
  await page.getByRole("button", { name: "Renommer tone", exact: true }).click();
  await expect(page.locator(".cloud-section .row")).toContainText(["Ma chanson"]);

  // Un salon : le nom du profil est proposé, l'onglet « Mon compte » ajoute les médias en un clic.
  await page.goto("/");
  const createCard = page.getByRole("article").filter({ hasText: "Créer un salon" });
  await expect(createCard.getByLabel("Votre nom")).toHaveValue(username);
  await createCard.getByRole("button", { name: "Créer un salon" }).click();
  await page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
  const code = page.url().split("/").pop();
  await openTab(page, "Mon compte");
  for (const title of ["Ma chanson", "clip-h264-aac"]) {
    await page.getByRole("button", { name: `Ajouter « ${title} » au salon` }).first().click();
    await expect(page.getByText(`« ${title} » est ajouté au salon.`)).toBeVisible();
  }

  // Un invité sans compte voit les médias rangés chez Mia, lance la chanson : lecture pour les deux.
  const guest = await newPerson(browser);
  await joinRoom(guest, code, "Invité");
  await expect(treeRow(guest, "Ma chanson")).toBeVisible();
  // Mia est entrée avec son compte : l'invité voit son nom (celui du profil) avec le badge ✓.
  await expect(participants(guest).filter({ hasText: username }).getByRole("img", { name: "a un compte" })).toBeAttached();
  await expect(guest.getByRole("tab", { name: "Mon compte" })).toHaveCount(0);
  await treeRowButton(guest, "Ma chanson").click();
  await Promise.all([waitForPlayer(page), waitForPlayer(guest)]);
  await waitForPlaying(page, guest);

  // Déconnexion dans le salon : l'onglet disparaît, le salon continue.
  await accountMenuItem(page, "Se déconnecter");
  await expect(signInLink(page)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Mon compte" })).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
  expect((await player(page)).paused).toBe(false);

  // Reconnexion : tout est là, après rechargement aussi.
  await signInLink(page).click();
  await fillLogin(page, username, PASSWORD);
  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
  await page.goto("/library");
  await expect(page.locator(".cloud-section .row")).toHaveCount(3);
  await expect(page.locator(".local-section .row")).toHaveCount(1);

  // Supprimer « Ma chanson » : elle disparaît aussi du salon de l'invité.
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Supprimer « Ma chanson » de ma bibliothèque" }).click();
  await expect(page.getByText("« Ma chanson » a été supprimé.")).toBeVisible();
  await expect(treeRow(guest, "Ma chanson")).toHaveCount(0);
  await expect(treeRow(guest, "clip-h264-aac")).toBeVisible();
});

test("coupure de réseau : Sam est prévenu, se reconnecte tout seul, et rattrape la lecture", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const movie = named("long-music-8min.wav");
  await uploadFile(page, movie, { timeout: 120_000 });
  await treeRowButton(sam, titleOf(movie)).click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  await waitForPlaying(page, sam);

  // Sam perd le réseau 4 secondes ; pendant ce temps, Alex déplace la lecture.
  await sam.context().setOffline(true);
  await expect(sam.getByText(/Connexion au salon perdue|Reconnexion au salon/).first()).toBeVisible({ timeout: 30_000 });
  await seekTo(page, 200);
  await sam.waitForTimeout(2000);
  await sam.context().setOffline(false);

  await expect(sam.getByText(/Connexion au salon perdue|Reconnexion au salon/)).toHaveCount(0, { timeout: 45_000 });
  await expect.poll(async () => Math.round((await player(sam)).time / 10), { timeout: 45_000 }).toBeGreaterThanOrEqual(20);
  await expect.poll(() => gap(page, sam), { timeout: 30_000 }).toBeLessThan(1.5);
  // La discussion remarche aussi.
  await say(sam, "De retour !");
  await expect(bubbles(page).last()).toContainText("De retour !");
});

test("rechargement en pleine lecture : on revient dans le salon, à la bonne position", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await uploadFile(page, named("long-music-8min.wav"), { timeout: 120_000 });
  await treeRowButton(sam, "long-music-8min").click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  await seekTo(page, 100);
  await waitForPlaying(page, sam);

  await sam.reload();
  await expect(sam).toHaveURL(new RegExp(`/rooms/${code}$`));
  await expect(participants(sam)).toHaveCount(2);
  // Après un rechargement le navigateur peut exiger un clic pour relancer le son.
  const join = sam.getByRole("button", { name: /Cliquer pour rejoindre/ });
  if (await join.isVisible().catch(() => false)) await join.click();
  await waitForPlayer(sam);
  await expect.poll(() => gap(page, sam), { timeout: 30_000 }).toBeLessThan(1.5);
  expect((await player(sam)).time).toBeGreaterThan(99);
});

test("arrivant tardif : il rejoint pendant la lecture et démarre à la position courante", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  await uploadFile(page, named("long-music-8min.wav"), { timeout: 120_000 });
  await treeRowButton(page, "long-music-8min").click();
  await waitForPlayer(page);
  await seekTo(page, 150);
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(150);

  const lou = await newPerson(browser);
  await joinRoom(lou, code, "Lou");
  await waitForPlayer(lou);
  const join = lou.getByRole("button", { name: /Cliquer pour rejoindre/ });
  if (await join.isVisible().catch(() => false)) await join.click();
  await expect.poll(async () => (await player(lou)).time, { timeout: 30_000 }).toBeGreaterThan(149);
  await expect.poll(() => gap(page, lou), { timeout: 30_000 }).toBeLessThan(1.5);
});

test("téléphone (375 × 667, tactile) : créer, rejoindre, envoyer, lire, discuter, sans débordement", async ({ browser }) => {
  const phone = { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
  const alex = await newPerson(browser, phone);
  const sam = await newPerson(browser, phone);
  const code = await createRoom(alex, "Alex");
  await joinRoom(sam, code, "Sam");

  await uploadFile(alex, named("tone.mp3"));
  await treeRowButton(sam, "tone").tap();
  await Promise.all([waitForPlayer(alex), waitForPlayer(sam)]);
  await waitForPlaying(alex, sam);
  await say(sam, "Ça passe sur téléphone");
  await expect(bubbles(alex).last()).toContainText("Ça passe sur téléphone");

  for (const person of [alex, sam]) {
    expect(await person.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
});

test("liens et codes invalides : jamais de page cassée", async ({ browser }) => {
  const person = await newPerson(browser);

  // Un lien de salon sans y être entré : l'accueil, avec le code prérempli.
  await person.goto("/rooms/ABCDEF");
  await expect(person).toHaveURL(/\/\?code=ABCDEF$/);
  await expect(person.getByLabel("Code du salon")).toHaveValue("ABCDEF");

  // Un code inconnu : message, et on peut corriger.
  await tryToJoin(person, "ZZZZZZ", "Sam");
  await expect(person.getByRole("article").filter({ hasText: "Rejoindre un salon" }).locator(".message.error")).toHaveText("Salon inconnu");

  // Une adresse qui n'existe pas : retour à l'accueil.
  await person.goto("/cette/page/n/existe/pas");
  await expect(person).toHaveURL(/\/$/);
  await expect(person.getByRole("button", { name: "Créer un salon" })).toBeVisible();

  // Nom vide ou trop long : refusé par le formulaire.
  await person.goto("/");
  const create = person.getByRole("article").filter({ hasText: "Créer un salon" });
  await create.getByLabel("Votre nom").fill("");
  await expect(create.getByRole("button", { name: "Créer un salon" })).toBeDisabled();
  await create.getByLabel("Votre nom").fill("x".repeat(40));
  expect((await create.getByLabel("Votre nom").inputValue()).length).toBeLessThanOrEqual(30);
});

test("langue et thème choisis dans le salon : retenus au rechargement, partout", async ({ page }) => {
  const code = await createRoom(page, "Alex");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await page.getByRole("button", { name: "Dark mode" }).click();
  await expect(page.getByRole("button", { name: "Leave" })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
  await expect(page.getByRole("button", { name: "Leave" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create a room" })).toBeVisible();
});

test("deux participants du même nom : deux personnes distinctes, chacune avec sa pastille", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const other = await newPerson(browser);
  await joinRoom(other, code, "Alex");
  await expect(participants(page)).toHaveCount(2);
  await expect(participants(other)).toHaveCount(2);
  await expect(page.locator(".participants li .you")).toHaveCount(1);
});
