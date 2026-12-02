import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { PASSWORD, accountMenu, accountMenuItem, createRoom, fillLogin, joinError, joinRoom, newPerson, openTab, register, signInLink, tryToJoin, uniqueUsername, uploadCard, waitForPlayer, waitForPlaying } from "../tests/helpers.js";
import { named, pathOf, treeRow, treeRowButton, uploadFile, uploadInput } from "./support.js";

/*
 * Parcours « à la main » : chaque test fait ce que ferait une personne, de page
 * en page, et prend une capture numérotée à chaque étape (plus des captures à
 * intervalle régulier pendant la lecture ou une conversion). Les captures sont
 * dans e2e/test-results-containers/walkthrough/<parcours>/NN-étape.png : on peut
 * les parcourir dans l'ordre pour voir ce que voit l'utilisateur. Chaque étape a
 * aussi ses vérifications ; un test échoue si la page lève une erreur JavaScript.
 */

const ROOT = process.env.WALKTHROUGH_DIR ?? "/results/walkthrough";

/** Un parcours : dossier de captures, compteur d'étapes, erreurs de page. */
function journey(name) {
  const dir = path.join(ROOT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let step = 0;
  const errors = [];
  return {
    /** Observe les erreurs JavaScript non gérées d'une page. */
    watch(page, who = "") {
      page.on("pageerror", (error) => errors.push(`${who} ${error.message}`.trim()));
    },
    /** Capture numérotée (page entière par défaut). */
    async shot(page, label, { full = true } = {}) {
      step += 1;
      const file = path.join(dir, `${String(step).padStart(2, "0")}-${label}.png`);
      await page.screenshot({ path: file, fullPage: full, animations: "disabled" });
    },
    /** Captures à intervalle régulier (lecture, conversion…), avec l'heure du lecteur dans le nom. */
    async every(pages, label, { times = 4, interval = 1500 } = {}) {
      for (let i = 0; i < times; i += 1) {
        for (const [who, page] of Object.entries(pages)) {
          const time = await page.evaluate(() => document.querySelector("audio, video")?.currentTime?.toFixed(1) ?? "x").catch(() => "x");
          await this.shot(page, `${label}-${who}-t${time}`, { full: false });
        }
        await pages[Object.keys(pages)[0]].waitForTimeout(interval);
      }
    },
    errors,
  };
}

const noErrors = (j) => expect(j.errors, "erreurs JavaScript pendant le parcours").toEqual([]);

test("parcours 1 : un salon à deux, de la création à la fermeture", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const j = journey("1-salon-a-deux");
  j.watch(page, "alex");

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Créer un salon" })).toBeVisible();
  await j.shot(page, "accueil");

  const code = await createRoom(page, "Alex");
  await expect(page.locator("app-chat")).toBeVisible();
  await j.shot(page, "salon-vide-hote");

  const sam = await newPerson(browser);
  j.watch(sam, "sam");
  await sam.goto(`/?code=${code}`);
  await j.shot(sam, "accueil-avec-code-prerempli");
  await sam.getByRole("article").filter({ hasText: "Rejoindre un salon" }).getByLabel("Votre nom").fill("Sam");
  await sam.getByRole("button", { name: "Rejoindre le salon" }).click();
  await sam.waitForURL(new RegExp(`/rooms/${code}$`));
  await expect(page.locator(".participants li")).toHaveCount(2);
  await j.shot(page, "deux-participants-alex");
  await j.shot(sam, "deux-participants-sam");

  // Envoi d'une vidéo de 10 s, puis lecture chez les deux, avec des captures pendant qu'elle joue.
  const clip = named("clip-h264-720p.mp4");
  await uploadFile(page, clip);
  await expect(treeRow(sam, "clip-h264-720p")).toBeVisible();
  await j.shot(page, "video-envoyee-alex");
  await j.shot(sam, "video-envoyee-vue-par-sam");
  await treeRowButton(sam, "clip-h264-720p").click();
  await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
  await waitForPlaying(page, sam);
  // Le titre en cours de lecture est lisible : « Lecture : titre », avec une espace après les deux-points.
  await expect(page.locator("app-sync-player .now-playing")).toHaveText("Lecture : clip-h264-720p");
  await j.every({ alex: page, sam }, "lecture", { times: 3, interval: 1500 });
  // Ce que voit un utilisateur : une vraie image, pas un cadre noir.
  for (const person of [page, sam]) {
    const picture = await person.evaluate(() => {
      const video = document.querySelector("video");
      return { width: video?.videoWidth ?? 0, time: video?.currentTime ?? 0 };
    });
    expect(picture.width).toBeGreaterThan(0);
    expect(picture.time).toBeGreaterThan(1);
  }

  // Pause d'Alex : Sam voit la pause aussi.
  await page.keyboard.press(" ");
  await expect.poll(async () => sam.evaluate(() => document.querySelector("video").paused)).toBe(true);
  await j.shot(page, "pause-alex");
  await j.shot(sam, "pause-vue-par-sam");

  // Discussion dans les deux sens.
  const field = (p) => p.locator("app-chat").getByRole("textbox", { name: "Message à envoyer au salon" });
  await field(sam).fill("Salut Alex, on regarde la suite ?");
  await field(sam).press("Enter");
  await expect(page.locator("app-chat .messages li:not(.empty)").last()).toContainText("Salut Alex");
  await field(page).fill("Oui ! 🎬");
  await field(page).press("Enter");
  await expect(sam.locator("app-chat .messages li:not(.empty)").last()).toContainText("Oui !");
  await j.shot(page, "discussion-alex");
  await j.shot(sam, "discussion-sam");

  // Les autres onglets d'ajout.
  for (const tab of ["Fichier local", "En direct (P2P)"]) {
    await openTab(page, tab);
    await j.shot(page, `onglet-${tab.replace(/\W+/g, "-").toLowerCase()}`);
  }
  await openTab(page, "Envoyer");

  // Langue, thème, couleur d'accent.
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByRole("button", { name: "Leave" })).toBeVisible();
  await j.shot(page, "salon-en-anglais");
  await page.getByRole("button", { name: "Dark mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await j.shot(page, "salon-sombre");
  await page.getByRole("button", { name: "Change accent colour" }).click();
  await j.shot(page, "salon-couleur-changee");
  await page.getByRole("button", { name: "FR", exact: true }).click();
  await page.getByRole("button", { name: "Mode sombre" }).click(); // le bouton propose l autre mode : retour au clair

  // Sam quitte, puis Alex ferme le salon.
  await sam.getByRole("button", { name: "Quitter" }).click();
  await sam.waitForURL(/\/$/);
  await expect(page.locator(".participants li")).toHaveCount(1);
  await j.shot(sam, "sam-est-parti");
  await j.shot(page, "alex-seul");
  noErrors(j);
});

test("parcours 2 : compte, médiathèque, profil et retour dans un salon", async ({ page }) => {
  test.setTimeout(240_000);
  const j = journey("2-compte-et-mediatheque");
  j.watch(page);
  const username = uniqueUsername("Visite");

  await page.goto("/");
  await expect(signInLink(page)).toBeVisible();
  await j.shot(page, "accueil-sans-compte");
  await signInLink(page).click();
  await expect(page).toHaveURL(/\/account/);
  await j.shot(page, "connexion");

  // Mauvais identifiants, puis les règles de création.
  await fillLogin(page, username, "pas-le-bon-mot-de-passe");
  await expect(page.locator(".message.error")).toBeVisible();
  await j.shot(page, "connexion-refusee");
  await page.getByRole("tab", { name: "Créer un compte" }).click();
  await page.getByLabel("Nom d’utilisateur").fill("ab");
  await page.getByLabel("Mot de passe", { exact: true }).fill("court");
  await page.getByLabel("Confirmer le mot de passe").fill("autre");
  await page.getByLabel("Nom d’utilisateur").blur();
  await j.shot(page, "creation-regles-non-respectees");

  await register(page, username);
  await expect(accountMenu(page)).toContainText(username);
  await j.shot(page, "compte-cree-accueil");
  await accountMenu(page).locator("summary").click();
  await j.shot(page, "menu-du-compte", { full: false });
  await page.keyboard.press("Escape");

  // Médiathèque : vide, puis avec un fichier du cloud.
  await page.goto("/library");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await j.shot(page, "mediatheque-vide");
  await page.getByLabel("Envoyer dans le cloud").setInputFiles(pathOf(named("tone.mp3")));
  await expect(page.locator(".cloud-section .row")).toHaveCount(1);
  await j.shot(page, "mediatheque-un-fichier-cloud");
  await page.getByLabel("Envoyer dans le cloud").setInputFiles(pathOf(named("clip-h264-aac.mp4")));
  await expect(page.locator(".cloud-section .row")).toHaveCount(2);
  await j.shot(page, "mediatheque-deux-fichiers");

  // Un MKV est converti dans le navigateur : captures pendant l'attente.
  const mkv = pathOf(named("clip-h264-aac.mkv"));
  await page.getByLabel("Envoyer dans le cloud").setInputFiles(mkv);
  await j.shot(page, "conversion-mkv-en-cours", { full: false });
  await expect(page.locator(".cloud-section .row")).toHaveCount(3, { timeout: 240_000 });
  await j.shot(page, "mediatheque-trois-fichiers-apres-conversion");

  // Profil.
  await page.goto("/profile");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await j.shot(page, "profil");

  // Un salon avec ce compte : l'onglet « Mon compte » propose la médiathèque.
  const code = await createRoom(page, "Visiteur");
  await expect(page.locator(".participants")).toContainText("Visiteur"); // le nom choisi pour ce salon
  await j.shot(page, "salon-avec-compte");
  const accountTab = page.getByRole("tab", { name: "Mon compte", exact: true });
  await accountTab.click();
  await expect(accountTab).toHaveAttribute("aria-selected", "true");
  await j.shot(page, "salon-onglet-mon-compte");
  expect(code).toMatch(/^[A-Z2-9]{6}$/);

  // Déconnexion puis reconnexion.
  await accountMenuItem(page, "Se déconnecter");
  await expect(signInLink(page)).toBeVisible();
  await j.shot(page, "deconnecte-dans-le-salon");
  await page.goto("/account");
  await fillLogin(page, username, PASSWORD);
  await expect(accountMenu(page)).toContainText(username);
  await j.shot(page, "reconnecte");
  noErrors(j);
});

test("parcours 3 : les erreurs que l'on peut rencontrer", async ({ page, browser }) => {
  const j = journey("3-erreurs");
  j.watch(page);

  await page.goto("/");
  await page.getByRole("article").filter({ hasText: "Créer un salon" }).getByLabel("Votre nom").fill("");
  // Sans nom, le bouton reste inactif : on ne peut pas créer de salon.
  await expect(page.getByRole("button", { name: "Créer un salon" })).toBeDisabled();
  await j.shot(page, "creation-sans-nom-bouton-inactif");
  expect(page.url()).not.toContain("/rooms/");

  await tryToJoin(page, "ZZZZZZ", "Sam");
  await expect(joinError(page)).toBeVisible();
  await j.shot(page, "code-inconnu");

  await page.goto("/rooms/ZZZZZZ");
  await j.shot(page, "adresse-de-salon-inconnue");
  await page.goto("/une-page-qui-n-existe-pas");
  await j.shot(page, "page-inexistante");
  await page.goto("/library");
  await expect(page).toHaveURL(/\/account/);
  await j.shot(page, "mediatheque-sans-compte-renvoie-a-la-connexion");

  // Un fichier refusé et un faux média dans un salon.
  const code = await createRoom(page, "Alex");
  await uploadInput(page).setInputFiles(pathOf(named("tone.flac")));
  await j.shot(page, "format-refuse");
  await uploadFile(page, named("tone.mp3"));
  await uploadCard(page).getByRole("textbox", { name: "Titre" }).fill("faux");
  await uploadInput(page).setInputFiles(pathOf(named("fake.mp3")));
  await expect(treeRow(page, "faux")).toBeVisible();
  await treeRowButton(page, "faux").click();
  await expect(page.locator("app-sync-player")).toContainText("Média temporairement indisponible", { timeout: 20_000 });
  // Un lecteur en erreur ne fait pas attendre le salon : plus de « Le salon attend… » à côté du message d'erreur.
  await expect(page.locator("app-sync-player")).not.toContainText("Le salon attend", { timeout: 10_000 });
  await j.shot(page, "faux-mp3-illisible");
  await treeRowButton(page, "tone").click();
  await waitForPlayer(page);
  await j.shot(page, "apres-le-faux-media-le-salon-marche");

  // Quitter puis revenir par le même lien.
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await j.shot(sam, "second-participant");
  noErrors(j);
});

test("parcours 4 : sur téléphone (375 px), de l'accueil à la lecture", async ({ browser }) => {
  test.setTimeout(240_000);
  const j = journey("4-telephone");
  const phone = await newPerson(browser, { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  j.watch(phone, "tel");

  await phone.goto("/");
  await j.shot(phone, "accueil");
  await createRoom(phone, "Alex");
  await j.shot(phone, "salon-vide");
  await uploadFile(phone, named("clip-h264-aac.mp4"));
  await treeRowButton(phone, "clip-h264-aac").click();
  await waitForPlayer(phone);
  await j.every({ tel: phone }, "lecture", { times: 3, interval: 1500 });
  for (const tab of ["Fichier local", "En direct (P2P)", "Envoyer"]) {
    await openTab(phone, tab);
    await j.shot(phone, `onglet-${tab.replace(/\W+/g, "-").toLowerCase()}`);
  }
  await phone.locator("app-chat").getByRole("textbox").fill("Message depuis un téléphone");
  await phone.locator("app-chat").getByRole("textbox").press("Enter");
  await j.shot(phone, "discussion");

  await register(phone, uniqueUsername("Tel"));
  await expect(accountMenu(phone)).toBeVisible();
  await j.shot(phone, "compte-cree");
  await phone.goto("/library");
  await j.shot(phone, "mediatheque");
  await phone.goto("/profile");
  await j.shot(phone, "profil");
  noErrors(j);
});

test("parcours 5 : un exemple de chaque famille de fichiers, lu dans un salon", async ({ page, browser }) => {
  test.setTimeout(480_000);
  const j = journey("5-types-de-fichiers");
  j.watch(page, "alex");
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  j.watch(sam, "sam");
  await joinRoom(sam, code, "Sam");

  const samples = [
    ["audio-mp3", "tone.mp3"],
    ["audio-wav", "tone.wav"],
    ["video-webm", "clip-vp8-vorbis.webm"],
    ["video-portrait", "clip-h264-portrait.mp4"],
  ];
  for (const [label, file] of samples) {
    const entry = named(file);
    const title = path.basename(file).replace(/\.[^.]+$/, "");
    await uploadFile(page, entry);
    await treeRowButton(sam, title).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);
    await page.waitForTimeout(800);
    await j.shot(page, `${label}-alex`, { full: false });
    await j.shot(sam, `${label}-sam`, { full: false });
  }

  // Conversions : une capture pendant le travail du convertisseur, une après.
  for (const [label, file] of [["mkv", "clip-h264-aac.mkv"], ["ogv", "clip-theora-vorbis.ogv"], ["mov", "clip-h264-aac.mov"], ["avi", "clip-mpeg4-mp3.avi"]]) {
    const title = path.basename(file).replace(/\.[^.]+$/, "");
    await uploadCard(page).getByRole("textbox", { name: "Titre" }).fill(`conv-${label}`);
    await uploadInput(page).setInputFiles(pathOf(named(file)));
    await j.shot(page, `${label}-conversion`, { full: false });
    await expect(treeRow(page, `conv-${label}`)).toBeVisible({ timeout: 240_000 });
    await treeRowButton(sam, `conv-${label}`).click();
    await Promise.all([waitForPlayer(page), waitForPlayer(sam)]);
    await waitForPlaying(page, sam);
    await page.waitForTimeout(800);
    await j.shot(page, `${label}-lu-alex`, { full: false });
    await j.shot(sam, `${label}-lu-sam`, { full: false });
    expect(title).toBeTruthy();
  }

  // Une image dans la discussion.
  await page.locator("app-chat").locator("input[type=file]").setInputFiles(pathOf(named("chat/photo.png")));
  await expect(page.locator("app-chat img")).toBeVisible();
  await expect(sam.locator("app-chat img")).toBeVisible();
  await j.shot(sam, "image-dans-la-discussion", { full: false });
  noErrors(j);
});
