import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { BCRYPT_ROUNDS, LIBRARY_QUOTA_BYTES, MAX_NAME_LENGTH, SECRET, SESSION_TTL_SECONDS } from "../src/config.js";
import { quotaMessage } from "../src/routes/libraryRoutes.js";
import { User } from "../src/models/User.js";
import {
  INVALID_PASSWORD,
  INVALID_USERNAME,
  checkPassword,
  cleanUsername,
  compareWithDecoy,
  hashPassword,
  isValidPassword,
  readCookie,
  readUserToken,
  sessionCookieOptions,
  signUserToken,
} from "../src/services/authService.js";

/* -------------------------------------------------------------------------
 * Comptes : fonctions pures (pseudo, mot de passe, jeton, cookie), sans
 * réseau ni base de données.
 * ---------------------------------------------------------------------- */

test("pseudo : 3 à 20 caractères, lettres sans accent, chiffres, _ et -", () => {
  for (const ok of ["abc", "Reese", "reese_06", "a-b-c", "x".repeat(20)]) {
    assert.equal(cleanUsername(ok), ok, ok);
  }
  assert.equal(cleanUsername("  Reese  "), "Reese"); // espaces autour retirés
  for (const bad of ["ab", "x".repeat(21), "Réese", "re ese", "re.ese", "<b>", "", null, 42, {}]) {
    assert.equal(cleanUsername(bad), null, String(bad));
  }
});

test("mot de passe : 8 caractères au moins, 72 octets au plus, jamais tronqué", () => {
  assert.equal(isValidPassword("12345678"), true);
  assert.equal(isValidPassword("1234567"), false);
  assert.equal(isValidPassword("a".repeat(72)), true);
  assert.equal(isValidPassword("a".repeat(73)), false);
  // 8 caractères, mais compte en caractères et non en octets (é = 2 octets).
  assert.equal(isValidPassword("éééééééé"), true);
  // 37 « é » = 74 octets : refusé, bcrypt en ignorerait la fin.
  assert.equal(isValidPassword("é".repeat(37)), false);
  for (const bad of [null, undefined, 12345678, ["12345678"]]) assert.equal(isValidPassword(bad), false);
});

test("bcrypt : l'empreinte n'est pas le mot de passe et le reconnaît seul", async () => {
  const hash = await hashPassword("mot-de-passe-solide", 4);

  assert.notEqual(hash, "mot-de-passe-solide");
  assert.match(hash, /^\$2[aby]\$04\$/);
  assert.equal(await checkPassword("mot-de-passe-solide", hash), true);
  assert.equal(await checkPassword("Mot-de-passe-solide", hash), false);
  // Deux empreintes du même mot de passe diffèrent (sel aléatoire).
  assert.notEqual(await hashPassword("mot-de-passe-solide", 4), hash);
});

test("bcrypt : 12 tours par défaut en production", () => {
  assert.equal(BCRYPT_ROUNDS, 12);
});

test("pseudo inconnu : la comparaison de leurre est faite et échoue toujours", async () => {
  assert.equal(await compareWithDecoy("aucun-compte-n-a-ce-mot-de-passe", 4), false);
});

test("jeton de compte : type, identifiant et version ; refus des autres jetons", () => {
  const user = new User({ username: "Reese", usernameLower: "reese", passwordHash: "x", tokenVersion: 3 });
  const token = signUserToken(user);

  assert.deepEqual(readUserToken(token), { uid: user.id, ver: 3 });
  const { exp, iat } = jwt.decode(token);
  assert.equal(exp - iat, SESSION_TTL_SECONDS);

  // Un jeton de salon, d'URL de média, falsifié ou expiré n'est pas un jeton de compte.
  assert.equal(readUserToken(jwt.sign({ typ: "room", rid: "r", pid: "p" }, SECRET)), null);
  assert.equal(readUserToken(jwt.sign({ typ: "media-url", mid: "m" }, SECRET)), null);
  // Même avec un identifiant et une version, un autre type (ou aucun) est refusé.
  assert.equal(readUserToken(jwt.sign({ typ: "room", uid: user.id, ver: 3 }, SECRET)), null);
  assert.equal(readUserToken(jwt.sign({ uid: user.id, ver: 3 }, SECRET)), null);
  assert.equal(readUserToken(jwt.sign({ typ: "user", uid: user.id, ver: 0 }, "autre-secret")), null);
  assert.equal(readUserToken(jwt.sign({ typ: "user", uid: user.id, ver: 0 }, SECRET, { expiresIn: -10 })), null);
  assert.equal(readUserToken(jwt.sign({ typ: "user", uid: user.id }, SECRET)), null); // sans version
  assert.equal(readUserToken("n'importe quoi"), null);
});

test("lecture d'un cookie dans l'en-tête Cookie", () => {
  const header = "theme=dark; sp_session=abc.def.ghi; autre=1";
  assert.equal(readCookie(header, "sp_session"), "abc.def.ghi");
  assert.equal(readCookie(header, "theme"), "dark");
  assert.equal(readCookie(header, "absent"), null);
  assert.equal(readCookie("xsp_session=piege", "sp_session"), null); // nom exact seulement
  assert.equal(readCookie("sp_session=a%20b", "sp_session"), "a b");
  assert.equal(readCookie("sp_session=%E0%A4%A", "sp_session"), null); // encodage cassé
  assert.equal(readCookie(undefined, "sp_session"), null);
});

test("cookie de session : httpOnly, SameSite=Lax, 30 jours, Secure seulement en HTTPS", () => {
  assert.deepEqual(sessionCookieOptions({ secure: false }), {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    path: "/",
    maxAge: SESSION_TTL_SECONDS * 1000,
  });
  assert.equal(sessionCookieOptions({ secure: true }).secure, true);
});

test("compte public : jamais l'empreinte du mot de passe ; nom affiché = pseudo par défaut", () => {
  const user = new User({ username: "Reese", usernameLower: "reese", passwordHash: "$2b$secret" });
  const shown = user.toPublic();

  assert.deepEqual(Object.keys(shown).sort(), ["avatarColor", "createdAt", "displayName", "id", "username"]);
  assert.equal(shown.displayName, "Reese");
  assert.equal(shown.avatarColor, "teal");
  assert.equal(JSON.stringify(shown).includes("secret"), false);

  user.displayName = "Reese D.";
  assert.equal(user.toPublic().displayName, "Reese D.");
});

test("compte : couleur d'avatar limitée à la liste, nom affiché à 30 caractères", () => {
  const base = { username: "Reese", usernameLower: "reese", passwordHash: "x" };
  assert.ok(new User({ ...base, avatarColor: "rouge-vif" }).validateSync()?.errors.avatarColor);
  assert.ok(new User({ ...base, displayName: "x".repeat(31) }).validateSync()?.errors.displayName);
  assert.equal(new User({ ...base, avatarColor: "purple" }).validateSync(), undefined);
});

test("chaque message d'erreur des comptes et de la bibliothèque a sa traduction anglaise dans le frontend", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (file) => readFile(new URL(file, import.meta.url), "utf8");
  const backend = [
    await read("../src/routes/authRoutes.js"),
    await read("../src/middleware/userAuth.js"),
    await read("../src/services/authService.js"),
    await read("../src/routes/libraryRoutes.js"),
  ].join("\n");
  const translations = await read("../../frontend/src/app/shared/i18n/translations.ts");
  const english = translations.slice(translations.indexOf("SERVER_MESSAGES_EN"));

  // Tous les messages renvoyés par { message: "…" } dans les routes de compte.
  const sent = [...backend.matchAll(/message: "([^"]+)"/g)].map(([, text]) => text);
  // Messages construits avec ${…} : invisibles pour la recherche ci-dessus.
  const constants = [
    INVALID_USERNAME,
    INVALID_PASSWORD,
    `Nom affiché invalide (${MAX_NAME_LENGTH} caractères maximum)`,
    quotaMessage(LIBRARY_QUOTA_BYTES),
  ];
  const named = [...backend.matchAll(/const [A-Z_]+ = "([^"]+)";/g)].map(([, text]) => text);
  const all = [...new Set([...sent, ...constants, ...named])];

  assert.ok(all.length >= 9, `messages trouvés : ${all.length}`);
  for (const text of all) {
    assert.ok(english.includes(`'${text}'`) || english.includes(`"${text}"`), `traduction manquante : ${text}`);
  }
});

test("rafale de connexions : les calculs bcrypt se mettent en file, le serveur reste réactif et chaque résultat est juste", async () => {
  const rounds = 12;
  const hash = await hashPassword("un-bon-mot-de-passe", rounds);

  // Une minuterie qui bat toutes les 10 ms : son plus grand retard mesure la durée pendant laquelle
  // la boucle d'événements n'a pas pu servir une autre requête (ex. /api/health).
  let worst = 0;
  let last = Date.now();
  const ticker = setInterval(() => {
    worst = Math.max(worst, Date.now() - last);
    last = Date.now();
  }, 10);

  const attempts = [];
  for (let i = 0; i < 8; i += 1) attempts.push(checkPassword(i % 2 === 0 ? "un-bon-mot-de-passe" : "un-mauvais-mot", hash));
  const results = await Promise.all(attempts);
  clearInterval(ticker);

  assert.deepEqual(results, [true, false, true, false, true, false, true, false]);
  // Sans la file, 8 calculs simultanés bloquaient la boucle plus d'une seconde.
  assert.ok(worst < 600, `la boucle d'événements a été bloquée ${worst} ms`);
});

test("la file des calculs bcrypt ne perd aucune demande, même si l'une d'elles échoue", async () => {
  const hash = await hashPassword("abcdefgh", 4);
  const jobs = [
    checkPassword("abcdefgh", hash),
    checkPassword(undefined, hash).catch(() => "échec"),
    checkPassword("abcdefgi", hash),
    checkPassword("abcdefgh", hash),
    hashPassword("autre-mot-de-passe", 4).then((h) => checkPassword("autre-mot-de-passe", h)),
  ];
  assert.deepEqual(await Promise.all(jobs), [true, "échec", false, true, true]);
  // La file est de nouveau vide : un calcul suivant part tout de suite.
  assert.equal(await checkPassword("abcdefgh", hash), true);
});
