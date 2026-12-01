import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { SESSION_TTL_SECONDS } from "../src/config.js";
import { User } from "../src/models/User.js";
import { signUserToken } from "../src/services/authService.js";
import { sessionCookie, startTestApp } from "./helpers/testApp.js";

/* -------------------------------------------------------------------------
 * Comptes : inscription, connexion, déconnexion et session, par de vraies
 * requêtes HTTP. La base reste simulée en mémoire (voir helpers/fakeDb.js).
 * ---------------------------------------------------------------------- */

const PASSWORD = "mot-de-passe-solide";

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
const login = (username, password = PASSWORD) =>
  t.json("POST", "/api/auth/login", { body: { username, password } });
const accounts = () => t.db.all(User);

test("inscription : 201, compte public, session ouverte par un cookie httpOnly", async () => {
  const { response, user, cookie } = await t.register("Reese", PASSWORD);

  assert.equal(response.status, 201);
  assert.deepEqual(
    { username: user.username, displayName: user.displayName, avatarColor: user.avatarColor },
    { username: "Reese", displayName: "Reese", avatarColor: "teal" },
  );
  assert.ok(user.id);

  const header = response.headers.getSetCookie()[0];
  assert.ok(cookie);
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);
  assert.match(header, /Path=\//);
  assert.match(header, new RegExp(`Max-Age=${SESSION_TTL_SECONDS}`));
  assert.doesNotMatch(header, /Secure/i); // HTTP en local : Secure seulement en HTTPS

  // La session marche tout de suite.
  const session = await me(cookie);
  assert.equal(session.status, 200);
  assert.equal((await session.json()).user.id, user.id);
});

test("inscription : seule l'empreinte bcrypt est enregistrée, jamais le mot de passe", async () => {
  await t.register("Reese", PASSWORD);

  const [stored] = accounts();
  assert.equal(stored.usernameLower, "reese");
  assert.notEqual(stored.passwordHash, PASSWORD);
  assert.match(stored.passwordHash, /^\$2[aby]\$/);
});

test("inscription : pseudo déjà pris, sans tenir compte des majuscules (409)", async () => {
  await t.register("Reese", PASSWORD);

  for (const username of ["Reese", "reese", "REESE"]) {
    const response = await t.json("POST", "/api/auth/register", {
      body: { username, password: "un-autre-mot-de-passe" },
    });
    assert.equal(response.status, 409, username);
    assert.equal((await response.json()).message, "Ce pseudo est déjà pris");
  }
  assert.equal(accounts().length, 1);
});

test("inscription : pseudo ou mot de passe invalide (400), rien n'est créé", async () => {
  const cases = [
    [{ username: "ab", password: PASSWORD }, /Pseudo invalide/],
    [{ username: "Réese", password: PASSWORD }, /Pseudo invalide/],
    [{ username: "<script>", password: PASSWORD }, /Pseudo invalide/],
    [{ password: PASSWORD }, /Pseudo invalide/],
    [{ username: "Reese", password: "court" }, /Mot de passe invalide/],
    [{ username: "Reese", password: "a".repeat(73) }, /Mot de passe invalide/],
    [{ username: "Reese" }, /Mot de passe invalide/],
    [{ username: "Reese", password: 12345678 }, /Mot de passe invalide/],
  ];
  for (const [body, message] of cases) {
    const response = await t.json("POST", "/api/auth/register", { body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match((await response.json()).message, message);
    assert.equal(sessionCookie(response), null);
  }
  assert.equal(accounts().length, 0);
});

test("inscription et connexion n'acceptent que du JSON (415) : protection contre le CSRF", async () => {
  for (const url of ["/api/auth/register", "/api/auth/login", "/api/auth/logout"]) {
    // Ce qu'enverrait un formulaire HTML d'un autre site.
    const response = await fetch(t.base + url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `username=Reese&password=${PASSWORD}`,
    });
    assert.equal(response.status, 415, url);
    assert.equal((await response.json()).message, "Corps JSON requis");
  }
  assert.equal(accounts().length, 0);
});

test("connexion : 200 et nouvelle session, pseudo sans tenir compte des majuscules", async () => {
  const { user } = await t.register("Reese", PASSWORD);

  for (const username of ["Reese", "reese", "  REESE "]) {
    const response = await login(username);
    assert.equal(response.status, 200, username);
    assert.equal((await response.json()).user.id, user.id);
    const cookie = sessionCookie(response);
    assert.equal((await me(cookie)).status, 200);
  }
});

test("connexion refusée : même réponse 401 pour un mauvais mot de passe et un pseudo inconnu", async () => {
  await t.register("Reese", PASSWORD);

  const wrongPassword = await login("Reese", "pas-le-bon-mot-de-passe");
  const unknownUser = await login("Personne", PASSWORD);

  for (const response of [wrongPassword, unknownUser]) {
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { message: "Pseudo ou mot de passe incorrect" });
    assert.equal(sessionCookie(response), null);
  }
});

test("connexion : pseudo ou mot de passe manquant (400)", async () => {
  for (const body of [{}, { username: "Reese" }, { password: PASSWORD }, { username: " ", password: PASSWORD }, { username: ["Reese"], password: PASSWORD }]) {
    const response = await t.json("POST", "/api/auth/login", { body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).message, "Pseudo et mot de passe requis");
  }
});

test("session : sans cookie, cookie falsifié ou jeton d'un autre type, 401", async () => {
  const guest = await t.createRoom("Invité");

  assert.equal((await me()).status, 401);
  assert.equal((await me("sp_session=n-importe-quoi")).status, 401);
  // Un jeton de salon n'ouvre pas de session de compte.
  const response = await me(`sp_session=${guest.token}`);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { message: "Connexion requise" });
});

test("un jeton de compte n'ouvre pas un salon (le jeton de salon reste distinct)", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const userToken = cookie.split("=")[1];

  const response = await t.json("GET", "/api/rooms/current", { token: userToken });
  assert.equal(response.status, 401);
});

test("déconnexion : 204 et cookie effacé", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const response = await t.json("POST", "/api/auth/logout", { cookie, body: {} });

  assert.equal(response.status, 204);
  const header = response.headers.getSetCookie()[0];
  assert.match(header, /^sp_session=;/);
  assert.match(header, /Expires=Thu, 01 Jan 1970/);
  assert.match(header, /HttpOnly/i);
});

test("sessions fermées : un jeton d'une ancienne version du compte est refusé", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const [stored] = accounts();

  stored.tokenVersion += 1; // ce que fera un changement de mot de passe

  assert.equal((await me(cookie)).status, 401);
  // Un jeton à la nouvelle version, lui, est accepté.
  assert.equal((await me(`sp_session=${signUserToken(stored)}`)).status, 200);
});

test("compte supprimé : son ancienne session est refusée", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  await User.deleteMany({});

  assert.equal((await me(cookie)).status, 401);
});

test("aucune réponse ne contient le mot de passe ni son empreinte", async () => {
  const registered = await t.json("POST", "/api/auth/register", { body: { username: "Reese", password: PASSWORD } });
  const logged = await login("Reese");
  const session = await me(sessionCookie(logged));

  for (const response of [registered, logged, session]) {
    const text = await response.text();
    assert.equal(text.includes(PASSWORD), false);
    assert.equal(text.includes("$2"), false);
    assert.equal(text.toLowerCase().includes("hash"), false);
  }
});

test("les logs ne contiennent jamais le mot de passe", async () => {
  const lines = [];
  for (const level of ["log", "warn", "error", "debug", "info"]) {
    mock.method(console, level, (...args) => lines.push(args.map(String).join(" ")));
  }

  await t.register("Reese", PASSWORD);
  await login("Reese", PASSWORD);
  await login("Reese", "mauvais-mot-de-passe-123");
  await t.json("POST", "/api/auth/register", { body: { username: "x", password: PASSWORD } });

  assert.ok(lines.some((line) => line.includes("[auth]")));
  for (const line of lines) {
    assert.equal(line.includes(PASSWORD), false, line);
    assert.equal(line.includes("mauvais-mot-de-passe-123"), false, line);
  }
});

test("les invités sans compte créent et rejoignent toujours un salon", async () => {
  const host = await t.createRoom("Alex");
  const guest = await t.joinRoom(host.room.code, "Sam");

  assert.ok(host.token);
  assert.ok(guest.token);
  assert.equal(accounts().length, 0);
});

/* --- Limites par adresse IP et par pseudo ----------------------------------
 * Une application à part, derrière un « proxy » (TRUST_PROXY) : l'en-tête
 * X-Forwarded-For simule des visiteurs d'adresses différentes.
 */

test("limites : connexions ratées par adresse et par pseudo, inscriptions par adresse (429)", async (context) => {
  const saved = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = "1";
  const limited = await startTestApp({
    auth: { bcryptRounds: 4, limits: { failedLoginsPer15Min: 3, registrationsPerHour: 2 } },
  });
  context.after(async () => {
    await limited.stop();
    if (saved === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = saved;
  });
  const from = (ip) => ({ "x-forwarded-for": ip });
  const post = (url, body, ip) => limited.json("POST", url, { body, headers: from(ip) });

  // Inscriptions : 2 par heure et par adresse.
  assert.equal((await post("/api/auth/register", { username: "Reese", password: PASSWORD }, "10.0.0.1")).status, 201);
  assert.equal((await post("/api/auth/register", { username: "Alex", password: PASSWORD }, "10.0.0.1")).status, 201);
  const third = await post("/api/auth/register", { username: "Sam", password: PASSWORD }, "10.0.0.1");
  assert.equal(third.status, 429);
  assert.match((await third.json()).message, /Trop d'inscriptions/);
  assert.equal((await post("/api/auth/register", { username: "Sam", password: PASSWORD }, "10.0.0.2")).status, 201);

  // Par adresse : 3 échecs sur 3 pseudos différents (aucun n'atteint sa
  // propre limite), puis cette adresse est bloquée, même avec le bon mot de passe.
  for (const username of ["Inconnu1", "Inconnu2", "Inconnu3"]) {
    assert.equal((await post("/api/auth/login", { username, password: "faux-mot-de-passe" }, "10.0.0.3")).status, 401);
  }
  const blocked = await post("/api/auth/login", { username: "Alex", password: PASSWORD }, "10.0.0.3");
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).message, /Trop de tentatives/);
  // Depuis une autre adresse, Alex se connecte normalement.
  assert.equal((await post("/api/auth/login", { username: "Alex", password: PASSWORD }, "10.0.0.9")).status, 200);

  // Par pseudo : 3 échecs sur Sam, chacun depuis une adresse différente
  // (aucune n'atteint sa limite), puis Sam est bloqué partout…
  for (const ip of ["10.0.1.1", "10.0.1.2", "10.0.1.3"]) {
    assert.equal((await post("/api/auth/login", { username: "Sam", password: "faux-mot-de-passe" }, ip)).status, 401);
  }
  assert.equal((await post("/api/auth/login", { username: "SAM", password: PASSWORD }, "10.0.1.4")).status, 429);
  // … mais les autres comptes restent accessibles depuis cette nouvelle adresse.
  assert.equal((await post("/api/auth/login", { username: "Reese", password: PASSWORD }, "10.0.1.4")).status, 200);
});

test("pseudo inconnu : la réponse prend autant de temps (on ne devine pas quels pseudos existent)", async (context) => {
  // bcrypt à 10 tours (~50 ms par comparaison) : l'écart est mesurable.
  const slow = await startTestApp({
    auth: { bcryptRounds: 10, limits: { failedLoginsPer15Min: Infinity, registrationsPerHour: Infinity } },
  });
  context.after(() => slow.stop());
  await slow.register("Reese", PASSWORD);
  const timed = async (username) => {
    const start = performance.now();
    const response = await slow.json("POST", "/api/auth/login", { body: { username, password: "faux-mot-de-passe" } });
    assert.equal(response.status, 401);
    return performance.now() - start;
  };
  const median = (values) => values.sort((a, b) => a - b)[1];
  await timed("Personne"); // premier appel : prépare le leurre

  const known = median([await timed("Reese"), await timed("Reese"), await timed("Reese")]);
  const unknown = median([await timed("Personne"), await timed("Personne"), await timed("Personne")]);

  // Sans leurre, un pseudo inconnu répondrait en ~1 ms contre ~50 ms.
  assert.ok(unknown > known * 0.5, `inconnu ${unknown.toFixed(1)} ms, connu ${known.toFixed(1)} ms`);
});

test("cookie Secure quand la requête arrive en HTTPS par le proxy (Render)", async (context) => {
  const saved = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = "1";
  const proxied = await startTestApp();
  context.after(async () => {
    await proxied.stop();
    if (saved === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = saved;
  });

  const response = await proxied.json("POST", "/api/auth/register", {
    body: { username: "Reese", password: PASSWORD },
    headers: { "x-forwarded-proto": "https" },
  });

  assert.equal(response.status, 201);
  assert.match(response.headers.getSetCookie()[0], /; Secure/i);
});
