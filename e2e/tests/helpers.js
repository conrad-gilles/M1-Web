import path from "node:path";
import { expect } from "@playwright/test";

export const SONG = path.resolve(import.meta.dirname, "../../frontend/fichiers-audio-de-test/song1.mp3");

/**
 * Active l'aide de test du lecteur (window.__syncPlayer.drift) : elle simule
 * une vraie dérive, qu'un saut fait par script ne simule plus (il compterait
 * comme un saut de l'utilisateur avec les contrôles natifs).
 */
export const enableDebug = (context) =>
  context.addInitScript(() => localStorage.setItem("sharing_platform_debug", "1"));

/** Décale le lecteur de `seconds`, comme une dérive réelle. */
export const drift = (page, seconds) => page.evaluate((s) => window.__syncPlayer.drift(s), seconds);

/** Nouvelle « personne » : un contexte de navigateur, comme une fenêtre privée. */
export async function newPerson(browser, options = {}) {
  const context = await browser.newContext(options);
  await enableDebug(context);
  return context.newPage();
}

/** Crée un salon depuis l'accueil et renvoie son code. */
export async function createRoom(page, name = "Alex") {
  await page.goto("/");
  await page.getByRole("article").filter({ hasText: "Créer un salon" }).getByLabel("Votre nom").fill(name);
  await page.getByRole("button", { name: "Créer un salon" }).click();
  await page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
  return page.url().split("/").pop();
}

/** Remplit le formulaire « Rejoindre un salon » et l'envoie, sans attendre le résultat. */
export async function tryToJoin(page, code, name = "Sam") {
  await page.goto(`/?code=${code}`);
  await page.getByRole("article").filter({ hasText: "Rejoindre un salon" }).getByLabel("Votre nom").fill(name);
  await page.getByRole("button", { name: "Rejoindre le salon" }).click();
}

/** Rejoint un salon avec son code depuis l'accueil. */
export async function joinRoom(page, code, name = "Sam") {
  await tryToJoin(page, code, name);
  await page.waitForURL(new RegExp(`/rooms/${code}$`));
}

/** Message d'erreur affiché sous le formulaire « Rejoindre un salon ». */
export const joinError = (page) =>
  page.getByRole("article").filter({ hasText: "Rejoindre un salon" }).locator(".message.error");

/**
 * Panneau « Envoyer » (upload) des onglets « Ajouter un média ». Les onglets
 * « Fichier local » et « En direct (P2P) » ont aussi un champ Titre et un
 * champ fichier : on vise donc le bon panneau.
 */
export const uploadCard = (page) => page.locator("#panel-upload");

/** Ouvre le menu « Options du salon » (⋯) : changer le code, fermer le salon (hôte). */
export async function openRoomMenu(page) {
  await page.locator("details.more > summary").click();
  await expect(page.locator("details.more")).toHaveAttribute("open", "");
}

/** Ouvre un onglet de « Ajouter un média » (« Envoyer », « Fichier local », « En direct (P2P) »). */
export async function openTab(page, name) {
  const tab = page.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Ajoute le MP3 de test au salon. */
export async function uploadSong(page, title = "Song 1") {
  const card = uploadCard(page);
  await card.getByRole("textbox", { name: "Titre" }).fill(title);
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(SONG);
  await expect(page.locator(".tree-card .file-row", { hasText: title })).toBeVisible();
}

/** État du lecteur de la page. */
export function player(page) {
  return page.evaluate(() => {
    const el = document.querySelector("audio, video");
    return el ? { time: el.currentTime, paused: el.paused, ready: el.readyState, rate: el.playbackRate } : null;
  });
}

/** Attend que le lecteur ait chargé les métadonnées du média. */
export async function waitForPlayer(page) {
  await page.waitForFunction(() => (document.querySelector("audio, video")?.readyState ?? 0) >= 1);
}

/**
 * Un média choisi démarre tout seul pour tout le salon, dès que chacun l'a
 * chargé (sauf un média local) : attend que tous les lecteurs lisent.
 */
export async function waitForPlaying(...pages) {
  for (const page of pages) await expect.poll(async () => (await player(page))?.paused).toBe(false);
}

/** Écart de position entre deux lecteurs, en secondes. */
export async function gap(a, b) {
  const [x, y] = await Promise.all([player(a), player(b)]);
  return Math.abs(x.time - y.time);
}

/** Bouton principal du lecteur (Lecture / Pause). */
export const playButton = (page) => page.locator("app-sync-player .controls .main");

/**
 * Déplace tout le salon avec la barre de temps (Media Chrome) : comme elle,
 * on émet une demande de déplacement ; le lecteur l'envoie au salon.
 */
export async function seekTo(page, seconds) {
  await page.locator("app-sync-player media-time-range").evaluate((el, value) => {
    el.dispatchEvent(new CustomEvent("mediaseekrequest", { bubbles: true, composed: true, detail: value }));
  }, seconds);
}

/* --- Comptes (facultatifs) -------------------------------------------- */

export const PASSWORD = "mot-de-passe-solide";
let accounts = 0;
/** Pseudo unique pour la série de tests (20 caractères au plus). */
export const uniqueUsername = (base) => `${base}${Date.now().toString(36).slice(-5)}${(accounts += 1)}`;

/** Remplit et envoie le formulaire de création de compte (/account), sans attendre le résultat. */
export async function register(page, username, password = PASSWORD) {
  await page.goto("/account");
  await page.getByRole("tab", { name: "Créer un compte" }).click();
  await page.getByLabel("Nom d’utilisateur").fill(username);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
  await page.getByLabel("Confirmer le mot de passe").fill(password);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
}

/** Remplit et envoie le formulaire de connexion (/account), sans attendre le résultat. */
export async function login(page, username, password = PASSWORD) {
  await page.goto("/account");
  await fillLogin(page, username, password);
}

/** Remplit et envoie le formulaire de connexion de la page ouverte. */
export async function fillLogin(page, username, password = PASSWORD) {
  await page.getByLabel("Nom d’utilisateur").fill(username);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
  await page.locator("form").getByRole("button", { name: "Se connecter" }).click();
}

/** Menu du compte dans l'en-tête (connecté). */
export const accountMenu = (page) => page.locator("header .account-menu");

/** Ouvre le menu du compte et choisit une entrée (« Ma médiathèque », « Mon profil », « Se déconnecter »). */
export async function accountMenuItem(page, name) {
  const menu = accountMenu(page);
  if ((await menu.getAttribute("open")) === null) await menu.locator("summary").click();
  await menu.locator(".menu-panel").getByText(name, { exact: true }).click();
}

/** Lien discret « Se connecter » de l'en-tête (déconnecté). */
export const signInLink = (page) => page.locator("header").getByRole("link", { name: "Se connecter" });
