import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { Room } from "../src/models/Room.js";
import { User } from "../src/models/User.js";
import { signUserToken } from "../src/services/authService.js";
import { startTestApp } from "./helpers/testApp.js";

/* -------------------------------------------------------------------------
 * Comptes dans les salons : un participant entré avec un compte porte le
 * badge « a un compte » (account: true), vérifié par le serveur à partir du
 * cookie. Les invités entrent toujours sans compte. Vraies requêtes HTTP et
 * vrais WebSockets, base simulée en mémoire.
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

const create = (name, cookie, extra = {}) =>
  t.json("POST", "/api/rooms", { cookie, body: { name, ...extra } }).then((r) => r.json());
const join = (code, name, cookie, extra = {}) =>
  t.json("POST", `/api/rooms/${code}/join`, { cookie, body: { name, ...extra } }).then((r) => r.json());

test("invité : pas de badge, partout", async () => {
  const host = await create("Alex");
  const guest = await join(host.room.code, "Sam");

  assert.equal(host.participant.account, false);
  assert.equal(guest.participant.account, false);
  assert.deepEqual(guest.room.participants.map((p) => p.account), [false, false]);
});

test("avec un compte : badge à la création et à l'entrée, vu par tout le salon", async () => {
  const { cookie: reese } = await t.register("Reese", PASSWORD);
  const { cookie: alex } = await t.register("Alex", PASSWORD);

  const host = await create("Reese", reese);
  const guest = await join(host.room.code, "Sam"); // invité
  const member = await join(host.room.code, "Alex", alex);

  assert.equal(host.participant.account, true);
  assert.equal(member.participant.account, true);
  assert.deepEqual(
    member.room.participants.map(({ name, account }) => ({ name, account })),
    [
      { name: "Reese", account: true },
      { name: "Sam", account: false },
      { name: "Alex", account: true },
    ],
  );
  // GET /rooms/current, vu par l'invité.
  const current = await (await t.json("GET", "/api/rooms/current", { token: guest.token })).json();
  assert.deepEqual(current.participants.map((p) => p.account), [true, false, true]);
});

test("WebSocket : la liste des présents porte le badge", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const host = await create("Reese", cookie);
  const guest = await join(host.room.code, "Sam");

  const reese = await t.connect(host.token);
  const updated = reese.until("room:participants", (list) => list.length === 2);
  const sam = await t.connect(guest.token);

  assert.deepEqual(
    (await updated).map(({ name, account }) => ({ name, account })),
    [
      { name: "Reese", account: true },
      { name: "Sam", account: false },
    ],
  );
  assert.deepEqual(sam.initial.participants.map((p) => p.account), [true, false]);
});

test("le badge ne se demande pas : account ou userId envoyés par le navigateur sont ignorés", async () => {
  const { user } = await t.register("Reese", PASSWORD);

  const host = await create("Pirate", undefined, { account: true, userId: user.id });
  const guest = await join(host.room.code, "Pirate2", undefined, { account: true, userId: user.id });

  assert.equal(host.participant.account, false);
  assert.equal(guest.participant.account, false);
  const [room] = t.db.all(Room);
  assert.deepEqual(room.participants.map((p) => p.userId), [null, null]);
});

test("cookie invalide, d'une ancienne version ou d'un compte supprimé : on entre quand même, en invité", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const [stored] = t.db.all(User);
  const oldVersion = `sp_session=${signUserToken(stored)}`;
  stored.tokenVersion += 1; // mot de passe changé ailleurs

  const host = await create("Alex", "sp_session=n-importe-quoi");
  for (const stale of [oldVersion, cookie]) {
    const entered = await t.json("POST", `/api/rooms/${host.room.code}/join`, { cookie: stale, body: { name: "Sam" } });
    assert.equal(entered.status, 200);
    assert.equal((await entered.json()).participant.account, false);
  }
  assert.equal(host.participant.account, false);
});

test("le nom reste libre : un compte peut entrer sous un autre nom que son profil", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const host = await create("Reese au salon", cookie);

  assert.deepEqual([host.participant.name, host.participant.account], ["Reese au salon", true]);
});

test("l'identifiant du compte n'est jamais montré aux autres participants", async () => {
  const { cookie, user } = await t.register("Reese", PASSWORD);
  const host = await create("Reese", cookie);
  const guest = await join(host.room.code, "Sam");
  const sam = await t.connect(guest.token);

  const responses = [
    JSON.stringify(host),
    JSON.stringify(guest),
    await (await t.json("GET", "/api/rooms/current", { token: guest.token })).text(),
    JSON.stringify(sam.initial),
  ];
  for (const text of responses) {
    assert.equal(text.includes(user.id), false);
    assert.equal(text.includes("userId"), false);
  }
});

test("compte et salon restent séparés : se déconnecter du compte ne fait pas quitter le salon", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const host = await create("Reese", cookie);

  await t.json("POST", "/api/auth/logout", { cookie, body: {} });

  const current = await t.json("GET", "/api/rooms/current", { token: host.token });
  assert.equal(current.status, 200);
  assert.equal((await current.json()).participants[0].account, true); // entré avec son compte
});
