import path from "node:path";
import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, newPerson, uploadCard } from "./helpers.js";

/* Discussion du salon : en temps réel, historique pour les arrivants, texte jamais interprété. */

const chat = (page) => page.locator("app-chat");
const bubbles = (page) => chat(page).locator(".messages li:not(.empty)");

test("deux participants discutent en temps réel ; un arrivant voit l'historique", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await expect(chat(sam)).toContainText("Aucun message pour l’instant");

  // Alex écrit et appuie sur Entrée.
  await chat(page).getByRole("textbox", { name: "Message à envoyer au salon" }).fill("On lance le film ?");
  await chat(page).getByRole("textbox", { name: "Message à envoyer au salon" }).press("Enter");
  await expect(bubbles(sam)).toHaveCount(1);
  await expect(bubbles(sam).first()).toContainText("Alex");
  await expect(bubbles(sam).first()).toContainText("On lance le film ?");
  await expect(bubbles(page).first()).toContainText("Vous");
  await expect(chat(page).getByRole("textbox")).toHaveValue("");

  // Sam répond avec le bouton.
  await chat(sam).getByRole("textbox").fill("Oui, vas-y !");
  await chat(sam).getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(bubbles(page)).toHaveCount(2);
  await expect(bubbles(page).nth(1)).toContainText("Sam");

  // Lou arrive après coup : il voit la conversation.
  const lou = await newPerson(browser);
  await joinRoom(lou, code, "Lou");
  await expect(bubbles(lou)).toHaveCount(2);
  await expect(bubbles(lou).nth(0)).toContainText("On lance le film ?");
});

test("en plein écran : la discussion est à côté de la vidéo, on peut y écrire ; masquée, les messages passent par-dessus", async ({
  page,
  browser,
}) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const card = uploadCard(page);
  await card.locator('input[type="file"]:not([webkitdirectory])').setInputFiles(path.resolve(import.meta.dirname, "../fixtures/clip.mp4"));
  await page.locator(".media-actions button", { hasText: "▶" }).first().click();
  await page.waitForFunction(() => (document.querySelector("app-sync-player video")?.readyState ?? 0) >= 1);

  await page.locator("app-sync-player media-fullscreen-button").click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className)).toContain("stage");

  // La discussion est dans le cadre en plein écran : Alex lit et répond sans en sortir.
  const panel = page.locator(".stage app-chat");
  await expect(panel).toBeVisible();
  await chat(sam).getByRole("textbox").fill("Regarde cette scène !");
  await chat(sam).getByRole("textbox").press("Enter");
  await expect(panel.locator(".messages li")).toContainText(["Regarde cette scène !"]);
  await panel.getByRole("textbox").fill("Énorme !");
  await panel.getByRole("textbox").press("Enter");
  await expect(bubbles(sam).last()).toContainText("Énorme !");

  // Discussion masquée : le message suivant passe quelques secondes par-dessus la vidéo.
  await page.locator(".stage .controls").getByRole("button", { name: "Discussion" }).click();
  await expect(panel).toHaveCount(0);
  await chat(sam).getByRole("textbox").fill("Et celle-là !");
  await chat(sam).getByRole("textbox").press("Enter");
  const toast = page.locator(".stage .chat-toast");
  await expect(toast).toHaveText("Sam Et celle-là !");
  await expect(toast).toBeHidden({ timeout: 9000 });
});

test("un message contenant du HTML est affiché tel quel, sans être exécuté", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  let alerted = false;
  sam.on("dialog", (dialog) => ((alerted = true), dialog.dismiss()));

  await chat(page).getByRole("textbox").fill('<img src=x onerror="alert(1)">');
  await chat(page).getByRole("textbox").press("Enter");

  await expect(bubbles(sam).first().locator(".text")).toHaveText('<img src=x onerror="alert(1)">');
  expect(await bubbles(sam).first().locator("img").count()).toBe(0);
  await sam.waitForTimeout(300);
  expect(alerted).toBe(false);
});

test("images dans la discussion : une photo réduite et un GIF tel quel, vus par tout le salon", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  // Une grande photo (3000 × 2000), dessinée par le navigateur.
  const photo = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    const context = canvas.getContext("2d");
    const gradient = context.createLinearGradient(0, 0, 3000, 2000);
    gradient.addColorStop(0, "#123d32");
    gradient.addColorStop(1, "#f2b705");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 3000, 2000);
    return canvas.toDataURL("image/png").split(",")[1];
  });

  // Alex écrit une légende, puis choisit la photo avec le bouton image.
  await chat(page).getByRole("textbox", { name: "Message à envoyer au salon" }).fill("Le coucher de soleil");
  await chat(page).locator("input[type=file]").setInputFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.from(photo, "base64"),
  });

  const image = bubbles(sam).first().locator("img");
  await expect(image).toBeVisible();
  await expect(bubbles(sam).first()).toContainText("Le coucher de soleil");
  // Réduite à 1280 px de large avant l'envoi.
  await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBe(1280);
  await expect(chat(page).getByRole("textbox")).toHaveValue("");

  // Sam envoie un GIF (1 × 1), qui arrive tel quel.
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  await chat(sam).locator("input[type=file]").setInputFiles({ name: "rire.gif", mimeType: "image/gif", buffer: gif });
  const received = bubbles(page).nth(1).locator("img");
  await expect(received).toBeVisible();
  expect(await received.evaluate((img) => img.naturalWidth)).toBe(1);
  await expect(bubbles(page).nth(1)).toContainText("Sam");

  // Un arrivant voit aussi les images de l'historique.
  const lou = await newPerson(browser);
  await joinRoom(lou, code, "Lou");
  await expect(bubbles(lou).locator("img")).toHaveCount(2);
});
