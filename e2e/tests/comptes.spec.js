import { expect, test } from "@playwright/test";
import {
  accountMenu,
  accountMenuItem,
  createRoom,
  fillLogin,
  joinRoom,
  login,
  newPerson,
  openTab,
  register,
  signInLink,
  uniqueUsername as unique,
} from "./helpers.js";

/*
 * Comptes facultatifs : création, connexion, déconnexion (page /account et
 * menu du compte de l'en-tête), et les invités sans compte qui continuent
 * d'utiliser les salons normalement. La base des tests est partagée pendant
 * la série : chaque test prend un pseudo unique.
 */

test("création : le menu du compte s'affiche dans l'en-tête et reste connecté après un rechargement", async ({ page }) => {
  const username = unique("Reese");
  await page.goto("/");
  await signInLink(page).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText("Facultatif", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Créer un compte" }).click();
  await expect(page.getByText("Aucune adresse e-mail demandée")).toBeVisible();

  await register(page, username);

  await expect(page).toHaveURL(/\/$/);
  await expect(accountMenu(page)).toContainText(username);
  await expect(accountMenu(page).locator(".account-avatar")).toHaveText(username[0].toUpperCase());
  await expect(signInLink(page)).toHaveCount(0);

  // La session est un cookie : elle survit au rechargement…
  await page.reload();
  await expect(accountMenu(page)).toContainText(username);
  // … et le JavaScript de la page ne peut pas le lire (httpOnly).
  expect(await page.evaluate(() => document.cookie)).not.toContain("sp_session");
  const [cookie] = (await page.context().cookies()).filter((c) => c.name === "sp_session");
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
});

test("déconnexion, puis connexion : mauvais mot de passe refusé, bon mot de passe accepté", async ({ page }) => {
  const username = unique("Alex");
  await register(page, username);
  await expect(accountMenu(page)).toBeVisible();

  await accountMenuItem(page, "Se déconnecter");
  await expect(signInLink(page)).toBeVisible();
  await page.reload();
  await expect(signInLink(page)).toBeVisible(); // le cookie est bien effacé

  await login(page, username, "pas-le-bon-mot-de-passe");
  await expect(page.locator(".message.error")).toHaveText("Pseudo ou mot de passe incorrect");
  await expect(page.getByLabel("Mot de passe", { exact: true })).toHaveValue("");
  await expect(accountMenu(page)).toHaveCount(0);

  // Pseudo sans tenir compte des majuscules.
  await login(page, username.toUpperCase());
  await expect(page).toHaveURL(/\/$/);
  await expect(accountMenu(page)).toContainText(username);
});

test("création refusée : pseudo déjà pris, règles vérifiées avant l'envoi", async ({ page, browser }) => {
  const username = unique("Sam");
  await register(page, username);
  await expect(accountMenu(page)).toBeVisible();

  const other = await newPerson(browser);
  await register(other, username.toLowerCase(), "un-autre-mot-de-passe");
  await expect(other.locator(".message.error")).toHaveText("Ce pseudo est déjà pris");

  // Règles côté navigateur : aucune requête pour un pseudo ou un mot de passe invalide.
  const requests = [];
  other.on("request", (request) => request.url().includes("/api/auth/register") && requests.push(request));
  await register(other, "é", "court");
  await expect(other.getByText("Pseudo invalide")).toBeVisible();
  await expect(other.getByText("Mot de passe invalide")).toBeVisible();
  expect(requests).toEqual([]);
});

test("se connecter depuis un salon ramène dans le salon, avec l'onglet « Mon compte »", async ({ page }) => {
  const username = unique("Lou");
  await register(page, username);
  await accountMenuItem(page, "Se déconnecter");
  await expect(signInLink(page)).toBeVisible();

  const code = await createRoom(page, "Lou");
  await expect(page.getByRole("tab", { name: "Mon compte" })).toHaveCount(0);
  await signInLink(page).click();
  await expect(page).toHaveURL(new RegExp(`/account\\?retour=%2Frooms%2F${code}$`));
  await expect(page.getByRole("link", { name: `Retour au salon ${code}` })).toBeVisible();
  await fillLogin(page, username);

  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
  await expect(accountMenu(page)).toContainText(username);
  await openTab(page, "Mon compte");
  await expect(page.locator("#panel-account")).toContainText("Rien ici pour l’instant.");
});

test("un invité sans compte reste dans son salon après un rechargement (le 401 de /api/auth/me ne l'éjecte pas)", async ({
  page,
  browser,
}) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await expect(signInLink(sam)).toBeVisible(); // Sam n'a pas de compte

  await sam.reload();
  await expect(sam).toHaveURL(new RegExp(`/rooms/${code}$`));
  await sam.waitForTimeout(1000);
  await expect(sam).toHaveURL(new RegExp(`/rooms/${code}$`));
  await expect(sam.getByText("Ce salon a été fermé")).toHaveCount(0);
});

test("se déconnecter dans un salon ne fait pas quitter le salon ; l'onglet « Mon compte » disparaît", async ({ page }) => {
  await register(page, unique("Max"));
  // Attendre le compte : naviguer tout de suite annulerait l'inscription en cours.
  await expect(accountMenu(page)).toBeVisible();
  const code = await createRoom(page, "Max");
  await expect(page.getByRole("tab", { name: "Mon compte" })).toBeVisible();

  await accountMenuItem(page, "Se déconnecter");

  await expect(signInLink(page)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Mon compte" })).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
});

test("téléphone 320 px : l'en-tête avec le compte ne déborde pas", async ({ browser }) => {
  const phone = await newPerson(browser, { viewport: { width: 320, height: 640 } });
  await register(phone, unique("Kim"));
  await expect(accountMenu(phone).locator(".account-avatar")).toBeVisible();

  // Le nom est masqué (la pastille suffit) et rien ne dépasse de l'écran.
  await expect(accountMenu(phone).locator(".account-name")).toBeHidden();
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("dans un salon : nom du profil proposé, badge ✓ pour le compte, pas pour l'invité", async ({ page, browser }) => {
  const username = unique("Zoe");
  await register(page, username);
  await expect(accountMenu(page)).toBeVisible();

  // Accueil : le nom du profil est déjà rempli.
  const createCard = page.getByRole("article").filter({ hasText: "Créer un salon" });
  await expect(createCard.getByLabel("Votre nom")).toHaveValue(username);
  await createCard.getByRole("button", { name: "Créer un salon" }).click();
  await page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
  const code = page.url().split("/").pop();

  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  for (const person of [page, sam]) {
    const zoe = person.locator(".participants li", { hasText: username });
    const guest = person.locator(".participants li", { hasText: "Sam" });
    await expect(zoe.getByRole("img", { name: "a un compte" })).toBeAttached();
    await expect(guest.getByRole("img", { name: "a un compte" })).toHaveCount(0);
  }
});
