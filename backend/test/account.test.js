import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/models/User.js";
import { sessionCookie, startTestApp } from "./helpers/testApp.js";

/* -------------------------------------------------------------------------
 * Compte connecté : profil (nom affiché, couleur), nouveau mot de passe (qui
 * ferme les autres sessions) et suppression du compte. Vraies requêtes HTTP,
 * base simulée en mémoire.
 * ---------------------------------------------------------------------- */

const PASSWORD = "mot-de-passe-solide";
const NEW_PASSWORD = "nouveau-mot-de-passe";

let t;

test.before(async () => {
  t = await startTestApp();
});
test.after(() => t.stop());
test.afterEach(() => {
  mock.restoreAll();
  t.db.reset();
});

const me = (cookie) => t.json("GET", "/api/auth/me", { cookie });
const login = (username, password) => t.json("POST", "/api/auth/login", { body: { username, password } });
const patchProfile = (cookie, body) => t.json("PATCH", "/api/auth/me", { cookie, body });
const changePassword = (cookie, current, next) =>
  t.json("POST", "/api/auth/password", { cookie, body: { current, next } });
const deleteAccount = (cookie, password) => t.json("DELETE", "/api/auth/me", { cookie, body: { password } });

/* --- Profil ------------------------------------------------------------- */

test("profil : nom affiché et couleur enregistrés, renvoyés par /me", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const response = await patchProfile(cookie, { displayName: "  Reese D.  ", avatarColor: "purple" });

  assert.equal(response.status, 200);
  assert.deepEqual(
    (({ username, displayName, avatarColor }) => ({ username, displayName, avatarColor }))((await response.json()).user),
    { username: "Reese", displayName: "Reese D.", avatarColor: "purple" },
  );
  const { user } = await (await me(cookie)).json();
  assert.equal(user.displayName, "Reese D.");
  assert.equal(user.avatarColor, "purple");
});

test("profil : un champ à la fois ; nom affiché vide = retour au pseudo", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  await patchProfile(cookie, { displayName: "Reese D." });

  const colorOnly = await (await patchProfile(cookie, { avatarColor: "orange" })).json();
  assert.equal(colorOnly.user.displayName, "Reese D."); // inchangé
  assert.equal(colorOnly.user.avatarColor, "orange");

  const cleared = await (await patchProfile(cookie, { displayName: "   " })).json();
  assert.equal(cleared.user.displayName, "Reese");
});

test("profil : valeurs invalides (400), et rien n'est modifié, même en partie", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const cases = [
    [{}, "Rien à modifier"],
    [{ displayName: "x".repeat(31) }, "Nom affiché invalide (30 caractères maximum)"],
    [{ displayName: 42 }, "Nom affiché invalide (30 caractères maximum)"],
    [{ avatarColor: "rouge-vif" }, "Couleur d'avatar inconnue"],
    // Nom valide mais couleur invalide : le nom ne doit pas être enregistré.
    [{ displayName: "Valide", avatarColor: "rouge-vif" }, "Couleur d'avatar inconnue"],
  ];
  for (const [body, message] of cases) {
    const response = await patchProfile(cookie, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).message, message);
  }
  const { user } = await (await me(cookie)).json();
  assert.deepEqual([user.displayName, user.avatarColor], ["Reese", "teal"]);
});

test("profil : le pseudo ne change pas, même si on l'envoie", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  await patchProfile(cookie, { username: "Pirate", usernameLower: "pirate", tokenVersion: 99, displayName: "R" });

  const [stored] = t.db.all(User);
  assert.deepEqual([stored.username, stored.usernameLower, stored.tokenVersion], ["Reese", "reese", 0]);
  assert.equal((await login("Reese", PASSWORD)).status, 200);
});

/* --- Protections communes ------------------------------------------------ */

test("sans session : 401 ; corps non JSON (formulaire d'un autre site) : 415", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  for (const [method, url, body] of [
    ["PATCH", "/api/auth/me", { displayName: "X" }],
    ["POST", "/api/auth/password", { current: PASSWORD, next: NEW_PASSWORD }],
    ["DELETE", "/api/auth/me", { password: PASSWORD }],
  ]) {
    assert.equal((await t.json(method, url, { body })).status, 401, `${method} ${url} sans session`);
    const form = await fetch(t.base + url, {
      method,
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "password=x",
    });
    assert.equal(form.status, 415, `${method} ${url} en formulaire`);
  }
  assert.equal(t.db.all(User).length, 1);
});

/* --- Mot de passe -------------------------------------------------------- */

test("nouveau mot de passe : cette session continue, toutes les autres sont fermées", async () => {
  const { cookie: first } = await t.register("Reese", PASSWORD);
  const other = sessionCookie(await login("Reese", PASSWORD)); // un autre navigateur

  const response = await changePassword(first, PASSWORD, NEW_PASSWORD);
  assert.equal(response.status, 200);
  const renewed = sessionCookie(response);
  assert.ok(renewed);

  assert.equal((await me(renewed)).status, 200); // ce navigateur, avec son nouveau cookie
  assert.equal((await me(first)).status, 401); // son ancien cookie
  assert.equal((await me(other)).status, 401); // l'autre navigateur

  assert.equal((await login("Reese", PASSWORD)).status, 401);
  assert.equal((await login("Reese", NEW_PASSWORD)).status, 200);
});

test("nouveau mot de passe : refusé si l'actuel est faux (403) ou le nouveau invalide (400)", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const wrong = await changePassword(cookie, "pas-le-bon-mot-de-passe", NEW_PASSWORD);
  assert.equal(wrong.status, 403);
  assert.equal((await wrong.json()).message, "Mot de passe actuel incorrect");

  const missing = await t.json("POST", "/api/auth/password", { cookie, body: { next: NEW_PASSWORD } });
  assert.equal(missing.status, 403);

  const tooShort = await changePassword(cookie, PASSWORD, "court");
  assert.equal(tooShort.status, 400);
  assert.match((await tooShort.json()).message, /Mot de passe invalide/);

  // Rien n'a changé : l'ancien mot de passe marche toujours, la session aussi.
  assert.equal((await me(cookie)).status, 200);
  assert.equal((await login("Reese", PASSWORD)).status, 200);
});

/* --- Suppression du compte ----------------------------------------------- */

test("suppression : mot de passe faux refusé (403), le compte reste", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const response = await deleteAccount(cookie, "pas-le-bon-mot-de-passe");

  assert.equal(response.status, 403);
  assert.equal((await response.json()).message, "Mot de passe actuel incorrect");
  assert.equal(t.db.all(User).length, 1);
  assert.equal((await me(cookie)).status, 200);
});

test("suppression : 204, cookie effacé, plus de session ni de connexion, le pseudo redevient libre", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const other = sessionCookie(await login("Reese", PASSWORD));

  const response = await deleteAccount(cookie, PASSWORD);

  assert.equal(response.status, 204);
  assert.match(response.headers.getSetCookie()[0], /^sp_session=;.*Expires=Thu, 01 Jan 1970/);
  assert.equal(t.db.all(User).length, 0);
  assert.equal((await me(cookie)).status, 401);
  assert.equal((await me(other)).status, 401);
  assert.equal((await login("Reese", PASSWORD)).status, 401);
  assert.equal((await t.register("reese", "un-autre-mot-de-passe")).response.status, 201);
});

test("suppression : seulement son propre compte", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  await t.register("Alex", PASSWORD);

  await deleteAccount(cookie, PASSWORD);

  assert.deepEqual(t.db.all(User).map((user) => user.username), ["Alex"]);
  assert.equal((await login("Alex", PASSWORD)).status, 200);
});

/* --- Limites et logs ------------------------------------------------------ */

test("les logs ne contiennent ni l'ancien ni le nouveau mot de passe", async () => {
  const lines = [];
  for (const level of ["log", "warn", "error", "debug", "info"]) {
    mock.method(console, level, (...args) => lines.push(args.map(String).join(" ")));
  }
  const { cookie } = await t.register("Reese", PASSWORD);

  const response = await changePassword(cookie, "faux-mot-de-passe-123", NEW_PASSWORD);
  const renewed = sessionCookie(await changePassword(cookie, PASSWORD, NEW_PASSWORD));
  await deleteAccount(renewed, NEW_PASSWORD);

  assert.equal(response.status, 403);
  assert.ok(lines.some((line) => line.includes("Compte supprimé")));
  for (const line of lines) {
    for (const secret of [PASSWORD, NEW_PASSWORD, "faux-mot-de-passe-123"]) {
      assert.equal(line.includes(secret), false, line);
    }
  }
});

// En dernier : une seconde application remplace la base simulée de User
// (voir startTestApp) ; les tests suivants n'utiliseraient plus celle de `t`.
test("un mot de passe actuel faux compte comme une connexion ratée (limite, 429)", async (context) => {
  const limited = await startTestApp({
    auth: { bcryptRounds: 4, limits: { failedLoginsPer15Min: 2, registrationsPerHour: Infinity } },
  });
  context.after(() => limited.stop());
  const { cookie } = await limited.register("Reese", PASSWORD);
  const tryDelete = (password) => limited.json("DELETE", "/api/auth/me", { cookie, body: { password } });

  assert.equal((await tryDelete("faux-1-mot-de-passe")).status, 403);
  assert.equal((await tryDelete("faux-2-mot-de-passe")).status, 403);
  const blocked = await tryDelete(PASSWORD); // même le bon est refusé maintenant
  assert.equal(blocked.status, 429);
  assert.equal(limited.db.all(User).length, 1);
  // La connexion de ce compte est bloquée elle aussi (même compteur).
  assert.equal((await limited.json("POST", "/api/auth/login", { body: { username: "reese", password: PASSWORD } })).status, 429);
});
