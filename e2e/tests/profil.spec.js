import { expect, test } from "@playwright/test";
import {
  PASSWORD,
  accountMenu,
  accountMenuItem,
  fillLogin,
  login,
  newPerson,
  register,
  signInLink,
  uniqueUsername,
} from "./helpers.js";

/*
 * « Mon profil » (/profile) : nom affiché et couleur de l'avatar, nouveau mot
 * de passe (qui ferme les autres sessions), suppression du compte.
 */

const NEW_PASSWORD = "nouveau-mot-de-passe";
const card = (page, title) => page.locator("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

/** Crée un compte et attend qu'il soit connecté. */
async function signedUp(page, base = "Reese") {
  const username = uniqueUsername(base);
  await register(page, username);
  await expect(accountMenu(page)).toBeVisible();
  return username;
}

test("le menu du compte mène à « Mon profil » ; nom et couleur changés partout, et gardés", async ({ page }) => {
  const username = await signedUp(page);

  await accountMenuItem(page, "Mon profil");
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByText(`Pseudo : ${username}`)).toBeVisible();

  await page.getByLabel("Nom affiché").fill("Éloïse");
  await page.getByRole("radio", { name: "Couleur violette" }).check();
  await expect(page.locator(".preview .avatar")).toHaveText("É");
  await card(page, "Profil").getByRole("button", { name: "Enregistrer" }).click();

  await expect(page.getByText("Profil enregistré.")).toBeVisible();
  const avatar = accountMenu(page).locator(".account-avatar");
  await expect(avatar).toHaveText("É");
  await expect(avatar).toHaveClass(/\bc2\b/); // violet
  await expect(accountMenu(page)).toContainText("Éloïse");

  await page.reload();
  await expect(accountMenu(page)).toContainText("Éloïse");
  await expect(page.getByLabel("Nom affiché")).toHaveValue("Éloïse");
  await expect(page.getByRole("radio", { name: "Couleur violette" })).toBeChecked();
});

test("/profile sans compte : la connexion, puis retour sur /profile", async ({ page }) => {
  const username = await signedUp(page, "Lou");
  await accountMenuItem(page, "Se déconnecter");
  await expect(signInLink(page)).toBeVisible();

  await page.goto("/profile");
  await expect(page).toHaveURL(/\/account\?retour=%2Fprofile$/);
  await fillLogin(page, username, PASSWORD);

  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole("heading", { name: "Mon compte", exact: true })).toBeVisible();
});

test("lien direct vers /profile avec une session valide : la page s'ouvre (pas de renvoi trop tôt)", async ({ page }) => {
  await signedUp(page, "Kim");

  await page.goto("/profile");

  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole("heading", { name: "Mon compte", exact: true })).toBeVisible();
});

test("nouveau mot de passe : l'autre navigateur est déconnecté, ce navigateur reste connecté", async ({ page, browser }) => {
  const username = await signedUp(page, "Sam");
  const other = await newPerson(browser);
  await login(other, username);
  await expect(accountMenu(other)).toBeVisible();

  await page.goto("/profile");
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
  await expect(accountMenu(page)).toBeVisible();
  // … l'autre est déconnecté.
  await other.reload();
  await expect(signInLink(other)).toBeVisible();

  await login(other, username, PASSWORD);
  await expect(other.locator(".message.error")).toHaveText("Pseudo ou mot de passe incorrect");
  await login(other, username, NEW_PASSWORD);
  await expect(accountMenu(other)).toBeVisible();
});

test("suppression du compte (depuis « Ma médiathèque ») : confirmation exigée, puis déconnecté et le pseudo redevient libre", async ({
  page,
}) => {
  const username = await signedUp(page, "Max");
  await page.goto("/library");
  await page.locator(".footer").getByRole("link", { name: "Supprimer mon compte" }).click();
  await expect(page).toHaveURL(/\/profile#delete$/);

  const danger = card(page, "Supprimer mon compte");
  const button = danger.getByRole("button", { name: "Supprimer mon compte" });
  await danger.getByLabel("Mot de passe, pour confirmer").fill(PASSWORD);
  await expect(button).toBeDisabled(); // la case n'est pas cochée
  await danger.getByLabel("Je comprends que c’est définitif").check();
  await button.click();

  await expect(page).toHaveURL(/\/$/);
  await expect(signInLink(page)).toBeVisible();
  await login(page, username);
  await expect(page.locator(".message.error")).toHaveText("Pseudo ou mot de passe incorrect");

  await register(page, username);
  await expect(accountMenu(page)).toBeVisible();
});

test("téléphone 320 px : la page « Mon profil » ne déborde pas", async ({ browser }) => {
  const phone = await newPerson(browser, { viewport: { width: 320, height: 640 } });
  await signedUp(phone, "Ana");

  await phone.goto("/profile");
  await expect(phone.getByRole("heading", { name: "Mon compte", exact: true })).toBeVisible();

  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
