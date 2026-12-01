import { expect, test } from "@playwright/test";
import { PASSWORD, createRoom, joinRoom, login, newPerson, register, uniqueUsername as unique } from "./helpers.js";

/*
 * Comptes facultatifs : inscription, connexion, déconnexion, et les invités
 * sans compte qui continuent d'utiliser les salons normalement. La base des
 * tests est partagée pendant la série : chaque test prend un pseudo unique.
 */

const header = (page) => page.locator("header");
const account = (page) => header(page).locator(".account");
const loginLink = (page) => header(page).getByRole("link", { name: "Se connecter" });

test("inscription : le compte s'affiche dans l'en-tête et reste connecté après un rechargement", async ({ page }) => {
  const username = unique("Reese");
  await page.goto("/");
  await loginLink(page).click();
  await expect(page).toHaveURL(/\/connexion$/);
  await page.getByRole("link", { name: "Créer un compte" }).click();
  await expect(page.getByText("il ne pourra pas être récupéré")).toBeVisible();

  await register(page, username);

  await expect(page).toHaveURL(/\/$/);
  await expect(account(page)).toContainText(username);
  await expect(account(page).locator(".avatar")).toHaveText(username[0].toUpperCase());
  await expect(loginLink(page)).toHaveCount(0);

  // La session est un cookie : elle survit au rechargement…
  await page.reload();
  await expect(account(page)).toContainText(username);
  // … et le JavaScript de la page ne peut pas le lire (httpOnly).
  expect(await page.evaluate(() => document.cookie)).not.toContain("sp_session");
  const [cookie] = (await page.context().cookies()).filter((c) => c.name === "sp_session");
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
});

test("déconnexion, puis connexion : mauvais mot de passe refusé, bon mot de passe accepté", async ({ page }) => {
  const username = unique("Alex");
  await register(page, username);
  await expect(account(page)).toBeVisible();

  await account(page).getByRole("button", { name: "Se déconnecter" }).click();
  await expect(loginLink(page)).toBeVisible();
  await page.reload();
  await expect(loginLink(page)).toBeVisible(); // le cookie est bien effacé

  await login(page, username, "pas-le-bon-mot-de-passe");
  await expect(page.locator(".message.error")).toHaveText("Pseudo ou mot de passe incorrect");
  await expect(page.getByLabel("Mot de passe", { exact: true })).toHaveValue("");
  await expect(account(page)).toHaveCount(0);

  // Pseudo sans tenir compte des majuscules.
  await login(page, username.toUpperCase());
  await expect(page).toHaveURL(/\/$/);
  await expect(account(page)).toContainText(username);
});

test("inscription refusée : pseudo déjà pris, règles vérifiées avant l'envoi", async ({ page, browser }) => {
  const username = unique("Sam");
  await register(page, username);
  await expect(account(page)).toBeVisible();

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

test("se connecter depuis un salon ramène dans le salon", async ({ page }) => {
  const username = unique("Lou");
  await register(page, username);
  await account(page).getByRole("button", { name: "Se déconnecter" }).click();
  await expect(loginLink(page)).toBeVisible();

  const code = await createRoom(page, "Lou");
  await loginLink(page).click();
  await expect(page).toHaveURL(new RegExp(`/connexion\\?retour=%2Frooms%2F${code}$`));
  await page.getByLabel("Pseudo").fill(username);
  await page.getByLabel("Mot de passe", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();

  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
  await expect(account(page)).toContainText(username);
});

test("un invité sans compte reste dans son salon après un rechargement (le 401 de /api/auth/me ne l'éjecte pas)", async ({
  page,
  browser,
}) => {
  const code = await createRoom(page, "Alex");
  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");
  await expect(loginLink(sam)).toBeVisible(); // Sam n'a pas de compte

  await sam.reload();
  await expect(sam).toHaveURL(new RegExp(`/rooms/${code}$`));
  await sam.waitForTimeout(1000);
  await expect(sam).toHaveURL(new RegExp(`/rooms/${code}$`));
  await expect(sam.getByText("Ce salon a été fermé")).toHaveCount(0);
});

test("se déconnecter dans un salon ne fait pas quitter le salon", async ({ page }) => {
  await register(page, unique("Max"));
  // Attendre le compte : naviguer tout de suite annulerait l'inscription en cours.
  await expect(account(page)).toBeVisible();
  const code = await createRoom(page, "Max");

  await account(page).getByRole("button", { name: "Se déconnecter" }).click();

  await expect(loginLink(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(new RegExp(`/rooms/${code}$`));
});

test("téléphone 320 px : l'en-tête avec le compte ne déborde pas", async ({ browser }) => {
  const phone = await newPerson(browser, { viewport: { width: 320, height: 640 } });
  await register(phone, unique("Kim"));
  await expect(account(phone).locator(".avatar")).toBeVisible();

  // Le nom est masqué (l'avatar suffit) et rien ne dépasse de l'écran.
  await expect(account(phone).locator(".account-name")).toBeHidden();
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("dans un salon : nom du profil proposé, badge ✓ pour le compte, pas pour l'invité", async ({ page, browser }) => {
  const username = unique("Zoe");
  await register(page, username);
  await expect(account(page)).toBeVisible();

  // Accueil : le nom du profil est déjà rempli.
  const createCard = page.getByRole("article").filter({ hasText: "Créer un salon" });
  await expect(createCard.getByLabel("Votre nom")).toHaveValue(username);
  await page.getByRole("button", { name: "Créer un salon" }).click();
  await page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
  const code = page.url().split("/").pop();

  const sam = await newPerson(browser);
  await joinRoom(sam, code, "Sam");

  for (const person of [page, sam]) {
    const zoe = person.locator(".participants li", { hasText: username });
    const guest = person.locator(".participants li", { hasText: "Sam" });
    await expect(zoe.getByRole("img", { name: "a un compte" })).toBeVisible();
    await expect(guest.getByRole("img", { name: "a un compte" })).toHaveCount(0);
  }
});
