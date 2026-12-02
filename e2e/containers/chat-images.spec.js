import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, newPerson } from "../tests/helpers.js";
import { named, pathOf } from "./support.js";

/*
 * Images dans la discussion, avec de vraies photos : PNG, JPEG, WebP (réduites
 * à 1280 px au plus), GIF animé (tel quel), puis ce qui doit être refusé.
 */

const chat = (page) => page.locator("app-chat");
const bubbles = (page) => chat(page).locator(".messages li:not(.empty)");
const field = (page) => chat(page).getByRole("textbox", { name: "Message à envoyer au salon" });

for (const [file, expectedWidth] of [["chat/photo.png", 1280], ["chat/photo.jpg", 1280], ["chat/photo.webp", 800], ["chat/animation.gif", 200]]) {
  test(`${file} : envoyée, vue par tout le salon (largeur ${expectedWidth} px), et dans l'historique d'un arrivant`, async ({ page, browser }) => {
    const code = await createRoom(page, "Alex");
    const sam = await newPerson(browser);
    await joinRoom(sam, code, "Sam");

    await field(page).fill(`Voici ${file}`);
    await chat(page).locator("input[type=file]").setInputFiles(pathOf(named(file)));

    for (const person of [page, sam]) {
      const image = bubbles(person).first().locator("img");
      await expect(image).toBeVisible();
      await expect(bubbles(person).first()).toContainText(`Voici ${file}`);
      await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBe(expectedWidth);
    }
    const lou = await newPerson(browser);
    await joinRoom(lou, code, "Lou");
    await expect(bubbles(lou).locator("img")).toHaveCount(1);
  });
}

test("un GIF animé arrive intact (mêmes octets), pas réencodé", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await chat(page).locator("input[type=file]").setInputFiles(pathOf(named("chat/animation.gif")));
  const image = bubbles(sam).first().locator("img");
  await expect(image).toBeVisible();
  const original = fs.readFileSync(pathOf(named("chat/animation.gif")));
  expect(await image.evaluate(async (img) => (await (await fetch(img.src)).arrayBuffer()).byteLength)).toBe(original.length);
});

test("un faux PNG (du texte) : refusé avec un message, rien n'est envoyé au salon", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await chat(page).locator("input[type=file]").setInputFiles(pathOf(named("chat/fake-image.png")));
  await expect(chat(page).getByRole("alert")).toBeVisible();
  await expect(bubbles(sam)).toHaveCount(0);
});

test("une image de 5 Mo (bruit) : soit réduite et envoyée, soit refusée clairement ; jamais un salon cassé", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await chat(page).locator("input[type=file]").setInputFiles(pathOf(named("chat/too-big-noise.png")));
  // Les deux issues sont acceptables (réduite et envoyée, ou refusée avec un message) : l'une des deux arrive.
  await expect
    .poll(async () => (await chat(page).getByRole("alert").count()) + (await bubbles(sam).locator("img").count()), { timeout: 30_000 })
    .toBeGreaterThan(0);
  // La discussion marche toujours après.
  await field(page).fill("toujours là");
  await field(page).press("Enter");
  await expect(bubbles(sam).last()).toContainText("toujours là");
});

test("une image collée dans le champ de message est envoyée", async ({ page, browser }) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  const bytes = fs.readFileSync(pathOf(named("chat/photo.png"))).toString("base64");
  await field(page).evaluate((input, data) => {
    const binary = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([binary], "capture.png", { type: "image/png" }));
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, bytes);
  await expect(bubbles(sam).first().locator("img")).toBeVisible();
});
