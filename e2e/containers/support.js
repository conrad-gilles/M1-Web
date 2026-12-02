import path from "node:path";
import { expect } from "@playwright/test";
import { MEDIA, REAL_FILES } from "../../docker/media/manifest.mjs";
import { player, uploadCard } from "../tests/helpers.js";

/* Aides communes des tests de navigateur « conteneurs ». */

export { MEDIA, REAL_FILES };
export const FILES_DIR = process.env.TESTFILES_DIR ?? "/testfiles";
export const group = (...names) => MEDIA.filter((entry) => names.includes(entry.group));
export const named = (file) => {
  const entry = MEDIA.find((item) => item.file === file);
  if (!entry) throw new Error(`Fichier de test inconnu : ${file}`);
  return entry;
};
/** Chemin complet d'un fichier de test (entrée du manifeste, ou nom d'un fichier réel). */
export const pathOf = (entryOrName) => path.join(FILES_DIR, typeof entryOrName === "string" ? entryOrName : entryOrName.file);
/** Titre court d'une entrée, sans dossier ni extension. */
export const titleOf = (entry) => path.basename(entry.file).replace(/\.[^.]+$/, "");

/** Champ fichier (pas dossier) du panneau « Envoyer » : choisir le fichier lance l'envoi. */
export const uploadInput = (page) => uploadCard(page).locator('input[type="file"]:not([webkitdirectory])');
export const treeRow = (page, text) => page.locator(".tree-card .file-row", { hasText: text });
export const treeRowButton = (page, text) => treeRow(page, text).locator(".row.file");

/** Envoie un fichier avec un titre, et attend qu'il apparaisse dans l'arborescence du salon. */
export async function uploadFile(page, entry, { title = titleOf(entry), timeout = 60_000, expectedTitle = title } = {}) {
  await uploadCard(page).getByRole("textbox", { name: "Titre" }).fill(title);
  await uploadInput(page).setInputFiles(pathOf(entry));
  await expect(treeRow(page, expectedTitle)).toBeVisible({ timeout });
}

/** Description du lecteur : type d'élément, durée, état, erreur du média. */
export function playerInfo(page) {
  return page.evaluate(() => {
    const el = document.querySelector("app-sync-player audio, app-sync-player video");
    if (!el) return null;
    return {
      tag: el.tagName.toLowerCase(),
      duration: el.duration,
      time: el.currentTime,
      paused: el.paused,
      ready: el.readyState,
      error: el.error ? { code: el.error.code, message: el.error.message } : null,
      width: el.videoWidth ?? 0,
      height: el.videoHeight ?? 0,
      src: el.currentSrc,
    };
  });
}

/** Attend que le lecteur lise réellement (le temps avance), et renvoie sa description. */
export async function expectPlaying(page, { atLeast = 0.5 } = {}) {
  await expect.poll(async () => (await player(page))?.paused, { timeout: 30_000 }).toBe(false);
  await expect.poll(async () => (await player(page))?.time ?? 0, { timeout: 30_000 }).toBeGreaterThan(atLeast);
  return playerInfo(page);
}
