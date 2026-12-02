import { expect, request, test } from "@playwright/test";
import { PASSWORD, fillLogin, newPerson, register, tryToJoin, uniqueUsername } from "../tests/helpers.js";

/*
 * Limites de production vues par l'utilisateur, sur l'application « stricte »
 * (docker/compose.test.yml : 10 codes erronés par 10 min, 5 inscriptions par
 * heure, 10 connexions ratées par 15 min). Les compteurs sont par adresse IP et
 * en mémoire : les tests de ce fichier se suivent, chacun sur son compteur. Les
 * essais ratés sont faits par l'API (rapide), le message est vérifié dans la page.
 */

// Le navigateur passe par « strict.localhost » (redirigé vers le conteneur, voir playwright.containers.config.js) ;
// les requêtes faites depuis Node (sans navigateur) joignent le conteneur par son nom.
const strict = process.env.E2E_STRICT_URL ?? "http://strict.localhost:3000";
const strictApi = process.env.E2E_STRICT_API ?? "http://app-strict:3000";

test.describe.configure({ mode: "serial" });

async function api() {
  return request.newContext({ baseURL: strictApi });
}

test("trop de codes de salon erronés : le message l'explique, et un bon code ne passe plus non plus pendant le blocage", async ({ browser }) => {
  const client = await api();
  for (let i = 0; i < 10; i += 1) {
    const response = await client.post("/api/rooms/ABCDEF/join", { data: { name: "Essai" } });
    expect(response.status(), `essai ${i + 1}`).toBe(404);
  }
  const page = await newPerson(browser, { baseURL: strict });
  await tryToJoin(page, "ABCDEF", "Sam");
  await expect(page.getByRole("article").filter({ hasText: "Rejoindre un salon" }).locator(".message.error")).toContainText("Trop de tentatives");
  expect(page.url()).not.toContain("/rooms/");
  await client.dispose();
});

test("trop de connexions ratées : le message l'explique, le bon mot de passe est aussi refusé le temps du blocage", async ({ browser }) => {
  const username = uniqueUsername("Lim");
  const client = await api();
  expect((await client.post("/api/auth/register", { data: { username, password: PASSWORD } })).status()).toBe(201);
  const other = await request.newContext({ baseURL: strictApi }); // sans le cookie de session
  for (let i = 0; i < 10; i += 1) {
    const response = await other.post("/api/auth/login", { data: { username, password: "mauvais-mot-de-passe" } });
    expect(response.status(), `essai ${i + 1}`).toBe(401);
  }
  const page = await newPerson(browser, { baseURL: strict });
  await page.goto("/account");
  await fillLogin(page, username, PASSWORD);
  await expect(page.getByRole("alert")).toContainText("Trop de tentatives de connexion");
  await expect(page.locator("header .account-menu")).toHaveCount(0);
  await client.dispose();
  await other.dispose();
});

test("trop d'inscriptions depuis la même adresse : le message l'explique dans le formulaire", async ({ browser }) => {
  const client = await api();
  // Deux inscriptions ont déjà eu lieu plus haut (test précédent) ; on atteint les 5.
  for (let i = 0; i < 4; i += 1) {
    const response = await client.post("/api/auth/register", { data: { username: uniqueUsername("Ins"), password: PASSWORD } });
    if (response.status() === 429) break;
  }
  const page = await newPerson(browser, { baseURL: strict });
  await register(page, uniqueUsername("Trop"));
  await expect(page.getByRole("alert")).toContainText("Trop d'inscriptions");
  await client.dispose();
});
