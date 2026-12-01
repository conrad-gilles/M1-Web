import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_HISTORY,
  CHAT_IMAGE_INVALID,
  CHAT_INVALID,
  CHAT_TOO_FAST,
  IMAGE_BUDGET_BYTES,
  MAX_CHAT_LENGTH,
  MAX_IMAGE_BYTES,
  RoomChat,
  imageType,
} from "../src/sync/chat.js";
import { startTestApp } from "./helpers/testApp.js";

/* -------------------------------------------------------------------------
 * Discussion du salon : règles (unitaires), puis vrais clients Socket.IO.
 * ---------------------------------------------------------------------- */

const ALEX = { id: "p1", name: "Alex" };

test("discussion : message nettoyé, horodaté, auteur venu du participant", () => {
  const chat = new RoomChat({ now: () => 1000 });

  const result = chat.post(ALEX, "  Salut tout le monde !  ");

  assert.equal(result.ok, true);
  assert.deepEqual(
    { from: result.message.from, text: result.message.text, at: result.message.at },
    { from: ALEX, text: "Salut tout le monde !", at: 1000 },
  );
  assert.match(result.message.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(chat.history(), [result.message]);
});

test("discussion : message vide, trop long ou qui n'est pas du texte → refusé", () => {
  const chat = new RoomChat();

  for (const text of ["", "   ", "x".repeat(MAX_CHAT_LENGTH + 1), 42, null, { text: "x" }]) {
    assert.deepEqual(chat.post(ALEX, text), { ok: false, message: CHAT_INVALID }, JSON.stringify(text));
  }
  assert.equal(chat.post(ALEX, "x".repeat(MAX_CHAT_LENGTH)).ok, true);
  assert.equal(chat.history().length, 1);
});

test("discussion : anti-spam, 5 messages en 5 s au plus par participant", () => {
  let time = 0;
  const chat = new RoomChat({ now: () => time });

  for (let i = 0; i < 5; i += 1) assert.equal(chat.post(ALEX, `m${i}`).ok, true);
  assert.deepEqual(chat.post(ALEX, "trop"), { ok: false, message: CHAT_TOO_FAST });
  // Les autres participants ne sont pas freinés.
  assert.equal(chat.post({ id: "p2", name: "Sam" }, "moi ça va").ok, true);

  time = 5001;
  assert.equal(chat.post(ALEX, "de nouveau").ok, true);
});

test("discussion : seuls les 200 derniers messages sont gardés", () => {
  let time = 0;
  const chat = new RoomChat({ now: () => (time += 10_000) });

  for (let i = 0; i < CHAT_HISTORY + 5; i += 1) chat.post(ALEX, `m${i}`);

  const history = chat.history();
  assert.equal(history.length, CHAT_HISTORY);
  assert.equal(history[0].text, "m5");
});

/* --- Images ----------------------------------------------------------------- */

/** Fausse image : la bonne signature au début, puis du remplissage. */
const PNG = (size = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size - 8)]);
const GIF = () => Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(32)]);
const WEBP = () => Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WEBP", "latin1"), Buffer.alloc(16)]);
const JPEG = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);

test("images : type reconnu d'après les octets (PNG, JPEG, GIF, WebP), rien d'autre", () => {
  assert.equal(imageType(PNG()), "image/png");
  assert.equal(imageType(JPEG()), "image/jpeg");
  assert.equal(imageType(GIF()), "image/gif");
  assert.equal(imageType(WEBP()), "image/webp");
  assert.equal(imageType(Buffer.from("<svg xmlns=...>")), null); // SVG : peut contenir du script
  assert.equal(imageType(Buffer.from("MZ exécutable")), null);
});

test("images : acceptées avec une légende ; refusées si inconnues, trop lourdes ou vides", () => {
  const chat = new RoomChat({ now: () => 1000 });

  const ok = chat.postImage(ALEX, GIF(), "  regardez ça  ");
  assert.equal(ok.ok, true);
  assert.deepEqual(
    { text: ok.message.text, type: ok.message.image.type, size: ok.message.image.size },
    { text: "regardez ça", type: "image/gif", size: GIF().length },
  );
  // ArrayBuffer ou Uint8Array (navigateur) : acceptés aussi.
  assert.equal(chat.postImage(ALEX, new Uint8Array(PNG())).ok, true);

  for (const [data, caption] of [
    [Buffer.from("pas une image"), ""],
    [PNG(MAX_IMAGE_BYTES + 1), ""],
    [Buffer.alloc(0), ""],
    ["texte", ""],
    [undefined, ""],
    [PNG(), "x".repeat(MAX_CHAT_LENGTH + 1)],
  ]) {
    assert.deepEqual(chat.postImage(ALEX, data, caption), { ok: false, message: CHAT_IMAGE_INVALID });
  }
  assert.equal(chat.history().length, 2);
});

test("images : même anti-spam que les messages", () => {
  const chat = new RoomChat({ now: () => 0 });
  for (let i = 0; i < 5; i += 1) assert.equal(chat.postImage(ALEX, PNG()).ok, true);
  assert.deepEqual(chat.postImage(ALEX, PNG()), { ok: false, message: CHAT_TOO_FAST });
});

test("images : au-delà de 10 Mo par salon, les plus anciennes quittent l'historique (message gardé, « expirée »)", () => {
  let time = 0;
  const chat = new RoomChat({ now: () => (time += 10_000) });
  const big = MAX_IMAGE_BYTES; // 2 Mo
  const count = IMAGE_BUDGET_BYTES / big + 2; // 7 images de 2 Mo

  for (let i = 0; i < count; i += 1) assert.equal(chat.postImage(ALEX, PNG(big), `image ${i}`).ok, true);

  const history = chat.history();
  assert.equal(history.length, count);
  assert.deepEqual(
    history.map((message) => Boolean(message.image.expired)),
    [true, true, false, false, false, false, false],
  );
  assert.equal(history[0].image.data, undefined); // les octets sont libérés
  assert.equal(history[0].text, "image 0");
  const kept = history.reduce((sum, message) => sum + (message.image.data ? message.image.size : 0), 0);
  assert.ok(kept <= IMAGE_BUDGET_BYTES);
});

/* --- Avec de vrais clients Socket.IO ------------------------------------- */

let t;
test.before(async () => {
  t = await startTestApp();
});
test.after(() => t.stop());

const send = (socket, text) => new Promise((resolve) => socket.emit("chat:send", text, resolve));

test("discussion en temps réel : diffusée à tout le salon, auteur tiré du jeton", async () => {
  const alex = await t.createRoom("Alex");
  const sam = await t.joinRoom(alex.room.code, "Sam");
  const alexSocket = await t.connect(alex.token);
  const samSocket = await t.connect(sam.token);

  const toSam = samSocket.next("chat:message");
  const toAlex = alexSocket.next("chat:message");
  assert.deepEqual(await send(alexSocket, "On lance le film ?"), { ok: true });

  const message = await toSam;
  assert.deepEqual({ from: message.from, text: message.text }, { from: { id: alex.participant.id, name: "Alex" }, text: "On lance le film ?" });
  assert.deepEqual(await toAlex, message); // l'auteur reçoit aussi son message
});

test("discussion : refus expliqué, et jamais vers un autre salon", async () => {
  const a = await t.createRoom("Alex");
  const b = await t.createRoom("Bea");
  const alexSocket = await t.connect(a.token);
  const beaSocket = await t.connect(b.token);
  const seenByBea = [];
  beaSocket.on("chat:message", (message) => seenByBea.push(message));

  assert.deepEqual(await send(alexSocket, "   "), { ok: false, message: CHAT_INVALID });
  assert.deepEqual(await send(alexSocket, "bonjour"), { ok: true });
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.deepEqual(seenByBea, []);
});

test("discussion : un arrivant tardif reçoit les messages précédents", async () => {
  const alex = await t.createRoom("Alex");
  const alexSocket = await t.connect(alex.token);
  await send(alexSocket, "premier");
  await send(alexSocket, "second");

  const sam = await t.joinRoom(alex.room.code, "Sam");
  const samSocket = await t.connect(sam.token);

  const history = await samSocket.chatHistory;
  assert.deepEqual(
    history.map((message) => ({ name: message.from.name, text: message.text })),
    [
      { name: "Alex", text: "premier" },
      { name: "Alex", text: "second" },
    ],
  );
});

test("image en temps réel : diffusée au salon en binaire ; un arrivant tardif la reçoit aussi", async () => {
  const alex = await t.createRoom("Alex");
  const sam = await t.joinRoom(alex.room.code, "Sam");
  const alexSocket = await t.connect(alex.token);
  const samSocket = await t.connect(sam.token);
  const image = GIF();

  const toSam = samSocket.next("chat:message");
  const sent = await new Promise((resolve) =>
    alexSocket.emit("chat:image", { data: image, caption: "le chat" }, resolve),
  );
  assert.deepEqual(sent, { ok: true });

  const message = await toSam;
  assert.deepEqual({ name: message.from.name, text: message.text, type: message.image.type }, { name: "Alex", text: "le chat", type: "image/gif" });
  assert.deepEqual(Buffer.from(message.image.data), image);

  const lou = await t.joinRoom(alex.room.code, "Lou");
  const louSocket = await t.connect(lou.token);
  const history = await louSocket.chatHistory;
  assert.deepEqual(Buffer.from(history.at(-1).image.data), image);

  const refused = await new Promise((resolve) =>
    alexSocket.emit("chat:image", { data: Buffer.from("<script>"), caption: "" }, resolve),
  );
  assert.deepEqual(refused, { ok: false, message: CHAT_IMAGE_INVALID });
});

test("image de près de 2 Mo : passe par Socket.IO (limite relevée à 3 Mo)", async () => {
  const alex = await t.createRoom("Alex");
  const alexSocket = await t.connect(alex.token);
  const back = alexSocket.next("chat:message");

  const sent = await new Promise((resolve) =>
    alexSocket.emit("chat:image", { data: PNG(MAX_IMAGE_BYTES), caption: "" }, resolve),
  );

  assert.deepEqual(sent, { ok: true });
  assert.equal((await back).image.size, MAX_IMAGE_BYTES);
});
