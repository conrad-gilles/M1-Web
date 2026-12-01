import { expect, test } from "@playwright/test";
import { PASSWORD, login, newPerson, register, uniqueUsername } from "./helpers.js";

/*
 * « Mon compte » (/profil) : nom affiché et couleur de l'avatar, nouveau mot
 * de passe (qui ferme les autres sessions), suppression du compte.
 */

const NEW_PASSWORD = "nouveau-mot-de-passe";
const account = (page) => page.locator("header .account");
const loginLink = (page) => page.locator("header").getByRole("link", { name: "Se connecter" });
const card = (page, title) => page.locator("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

/** Crée un compte et attend qu'il soit connecté. */
async function signedUp(page, base = "Reese") {
  const username = uniqueUsername(base);
  await register(page, username);
  await expect(account(page)).toBeVisible();
  return username;
}

test("l'avatar de l'en-tête mène à « Mon compte » ; nom et couleur changés partout, et gardés", async ({ page }) => {
  const username = await signedUp(page);

  await account(page).getByRole("link", { name: `Compte de ${username}` }).click();
  await expect(page).toHaveURL(/\/profil$/);
  await expect(page.getByText(`Pseudo : ${username}`)).toBeVisible();

  await page.getByLabel("Nom affiché").fill("Éloïse");
  await page.getByRole("radio", { name: "Couleur violette" }).check();
  await expect(page.locator(".preview .avatar")).toHaveText("É");
  await card(page, "Profil").getByRole("button", { name: "Enregistrer" }).click();

  await expect(page.getByText("Profil enregistré.")).toBeVisible();
  await expect(account(page).locator(".avatar")).toHaveText("É");
  await expect(account(page).locator(".avatar")).toHaveAttribute("data-color", "purple");
  await expect(account(page)).toContainText("Éloïse");

  await page.reload();
  await expect(account(page)).toContainText("Éloïse");
  await expect(page.getByLabel("Nom affiché")).toHaveValue("Éloïse");
  await expect(page.getByRole("radio", { name: "Couleur violette" })).toBeChecked();
});

test("/profil sans compte : la connexion, puis retour sur /profil", async ({ page }) => {
  const username = await signedUp(page, "Lou");
  await account(page).getByRole("button", { name: "Se déconnecter" }).click();
  await expect(loginLink(page)).toBeVisible();

  await page.goto("/profil");
  await expect(page).toHaveURL(/\/connexion\?retour=%2Fprofil$/);
  await page.getByLabel("Pseudo").fill(username);
  await page.getByLabel("Mot de passe", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();

  await expect(page).toHaveURL(/\/profil$/);
  await expect(page.getByRole("heading", { name: "Mon compte", exact: true })).toBeVisible();
});

test("lien direct vers /profil avec une session valide : la page s'ouvre (pas de renvoi trop tôt)", async ({ page }) => {
  await signedUp(page, "Kim");

  await page.goto("/profil");

  await expect(page).toHaveURL(/\/profil$/);
  await expect(page.getByRole("heading", { name: "Mon compte", exact: true })).toBeVisible();
});

test("nouveau mot de passe : l'autre navigateur est déconnecté, ce navigateur reste connecté", async ({ page, browser }) => {
  const username = await signedUp(page, "Sam");
  const other = await newPerson(browser);
  await login(other, username);
  await expect(account(other)).toBeVisible();

  await page.goto("/profil");
  const passwordCard = card(page, "Mot de passe");
  // Mot de passe actuel faux : refusé, rien ne change.
  await passwordCard.getByLabel("Mot de passe actuel").fill("pas-le-bon-mot-de-passe");
  await passwordCard.getByLabel("Nouveau mot de passe", { exact: true }).fill(NEW_PASSWORD);
  await passwordCard.getByLabel("Confirmer le nouveau mot de passe").fill(NEW_PASSWORD);
  await passwordCard.getByRole("button", { name: "Changer le mot de passe" }).click();
  await expect(passwordCard.locator(".message")).toHaveText("Mot de passe actuel incorrect");

  await passwordCard.getByLabel("Mot de passe actuel").fill(PASSWORD);
  await passwordCard.getByRole("button", { name: "Changer le mot de passe" }).click();
  await expect(passwordCard.locator(".message")).toContainText("Mot de passe changé");

  // Ce navigateur reste connecté, même après un rechargement…
  await page.reload();
  await expect(account(page)).toBeVisible();
  // … l'autre est déconnecté.
  await other.reload();
  await expect(loginLink(other)).toBeVisible();

  await login(other, username, PASSWORD);
  await expect(other.locator(".message.error")).toHaveText("Pseudo ou mot de passe incorrect");
  await login(other, username, NEW_PASSWORD);
  await expect(account(other)).toBeVisible();
});

test("suppression du compte : confirmation exigée, puis déconnecté et le pseudo redevient libre", async ({ page }) => {
  const username = await signedUp(page, "Max");
  await page.goto("/profil");
  const danger = card(page, "Supprimer mon compte");
  const button = danger.getByRole("button", { name: "Supprimer mon compte" });

  await danger.getByLabel("Mot de passe, pour confirmer").fill(PASSWORD);
  await expect(button).toBeDisabled(); // la case n'est pas cochée
  await danger.getByLabel("Je comprends que c’est définitif").check();
  await button.click();

  await expect(page).toHaveURL(/\/$/);
  await expect(loginLink(page)).toBeVisible();
  await login(page, username);
  await expect(page.locator(".message.error")).toHaveText("Pseudo ou mot de passe incorrect");

  await register(page, username);
  await expect(account(page)).toBeVisible();
});

test("téléphone 320 px : la page « Mon compte » ne déborde pas", async ({ browser }) => {
  const phone = await newPerson(browser, { viewport: { width: 320, height: 640 } });
  await signedUp(phone, "Ana");

  await phone.goto("/profil");
  await expect(phone.getByRole("heading", { name: "Mon compte", exact: true })).toBeVisible();

  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
