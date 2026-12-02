import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { ROOM_TTL_MS } from "../src/config.js";
import { LibraryItem } from "../src/models/LibraryItem.js";
import { Media } from "../src/models/Media.js";
import { User } from "../src/models/User.js";
import { purgeExpiredRooms } from "../src/services/roomService.js";
import { mp3, startTestApp } from "./helpers/testApp.js";

/* -------------------------------------------------------------------------
 * Bibliothèque perso : fichiers d'un compte qui survivent aux salons, ajout
 * à un salon sans renvoyer le fichier, quota, et surtout les règles de
 * suppression (le fichier d'une bibliothèque ne part qu'avec elle).
 * Vraies requêtes HTTP, base simulée, stockage dans un dossier temporaire.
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
  for (const file of t.storedFiles()) t.storage.remove(file);
});

/** Envoie un fichier dans la bibliothèque du compte (cookie). */
function libraryUpload(app, cookie, { file = mp3(), title, folder } = {}, headers = {}) {
  const form = new FormData();
  if (title) form.append("title", title);
  if (folder) form.append("folder", folder);
  if (file) form.append("file", new Blob([file.content], { type: file.type }), file.name);
  return fetch(app.base + "/api/library", { method: "POST", headers: { ...(cookie ? { cookie } : {}), ...headers }, body: form });
}

const LOCAL = { title: "Film du soir", duration: 5423.5, kind: "video", originalName: "Films/heat.mkv", size: 2.1e9 };

const list = (cookie, query = "") => t.json("GET", `/api/library${query}`, { cookie }).then((r) => r.json());
const addToRoom = (cookie, itemId, token) =>
  t.json("POST", `/api/library/${itemId}/add-to-room`, { cookie, token, body: {} });
const removeItem = (cookie, itemId) => t.json("DELETE", `/api/library/${itemId}`, { cookie, body: {} });
const deleteRoom = (host) =>
  t.json("DELETE", "/api/rooms/current", { token: host.token, headers: { "x-host-token": host.hostToken } });
/** Octets lus par l'URL de lecture d'un média du salon. */
async function streamed(token, mediaId) {
  const { url } = await (await t.json("GET", `/api/media/${mediaId}/url`, { token })).json();
  const response = await fetch(t.base + url);
  return response.status === 200 ? response.text() : response.status;
}

/** Un compte avec un fichier dans sa bibliothèque. */
async function accountWithSong(username = "Reese", content = "ID3-la-chanson") {
  const { cookie } = await t.register(username, PASSWORD);
  const response = await libraryUpload(t, cookie, { file: mp3(content), title: "La chanson" });
  assert.equal(response.status, 201);
  return { cookie, item: await response.json() };
}

/* --- Accès ---------------------------------------------------------------- */

test("bibliothèque réservée aux comptes : 401 sans session, même avec un jeton de salon", async () => {
  const host = await t.createRoom("Alex");
  const id = "64b0000000000000000000aa";
  const requests = [
    t.json("GET", "/api/library", { token: host.token }),
    libraryUpload(t, undefined, {}, { authorization: `Bearer ${host.token}` }),
    t.json("POST", "/api/library/local", { token: host.token, body: LOCAL }),
    t.json("DELETE", `/api/library/${id}`, { token: host.token, body: {} }),
    t.json("POST", `/api/library/${id}/add-to-room`, { token: host.token, body: {} }),
  ];
  for (const response of await Promise.all(requests)) {
    assert.equal(response.status, 401);
    assert.equal((await response.json()).message, "Connexion requise");
  }
  assert.deepEqual(t.storedFiles(), []);
});

/* --- Envoi ---------------------------------------------------------------- */

test("envoi : 201, fichier stocké, élément listé avec l'espace utilisé ; jamais de clé de stockage", async () => {
  const { cookie, item } = await accountWithSong();

  assert.deepEqual(
    { source: item.source, kind: item.kind, title: item.title, originalName: item.originalName, size: item.size },
    { source: "upload", kind: "audio", title: "La chanson", originalName: "morceau.mp3", size: "ID3-la-chanson".length },
  );
  assert.equal("storageKey" in item, false);
  assert.equal(t.storedFiles().length, 1);

  const page = await list(cookie);
  assert.deepEqual(page.items.map((entry) => entry.id), [item.id]);
  assert.equal(page.usedBytes, item.size);
  assert.equal(page.quotaBytes, 2 * 1024 * 1024 * 1024);
  assert.equal(JSON.stringify(page).includes(t.storedFiles()[0]), false);
});

test("envoi : sans titre, le nom du fichier ; dossier gardé", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const item = await (await libraryUpload(t, cookie, { folder: "Ma série" })).json();

  assert.equal(item.title, "morceau.mp3");
  assert.equal(item.folder, "Ma série");
});

test("envoi refusé : pas de fichier, format non accepté (400), rien n'est gardé", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const empty = await libraryUpload(t, cookie, { file: null });
  const wrong = await libraryUpload(t, cookie, { file: { content: "MZ", type: "application/x-msdownload", name: "virus.exe" } });

  assert.equal(empty.status, 400);
  assert.equal((await empty.json()).message, "Fichier requis");
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).message, "Format de média non accepté");
  assert.deepEqual(t.storedFiles(), []);
  assert.equal(t.db.all(LibraryItem).length, 0);
});

test("envoi demandé par un autre site (Sec-Fetch-Site: cross-site) : refusé (403), rien n'est gardé", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const forged = await libraryUpload(t, cookie, {}, { "sec-fetch-site": "cross-site" });
  const sameOrigin = await libraryUpload(t, cookie, {}, { "sec-fetch-site": "same-origin" });

  assert.equal(forged.status, 403);
  assert.equal((await forged.json()).message, "Requête d'un autre site refusée");
  assert.equal(sameOrigin.status, 201);
  assert.equal(t.db.all(LibraryItem).length, 1);
});

/* --- Fichiers locaux ------------------------------------------------------ */

test("fichier local : seulement ses métadonnées (nom, chemin, taille, durée, date), sans compter dans le quota", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);

  const response = await t.json("POST", "/api/library/local", {
    cookie,
    body: { ...LOCAL, folder: "Films", lastModified: 1_700_000_000_000 },
  });

  assert.equal(response.status, 201);
  const item = await response.json();
  assert.deepEqual(
    { source: item.source, title: item.title, originalName: item.originalName, size: item.size, duration: item.duration, folder: item.folder, lastModified: item.lastModified },
    { source: "local", title: "Film du soir", originalName: "Films/heat.mkv", size: 2.1e9, duration: 5423.5, folder: "Films", lastModified: 1_700_000_000_000 },
  );
  assert.deepEqual(t.storedFiles(), []);
  assert.equal((await list(cookie)).usedBytes, 0); // 2,1 Go déclarés, mais rien sur le serveur
});

test("fichier local invalide (400) ; corps non JSON (415)", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const cases = [
    [{ ...LOCAL, title: "" }, "Titre requis (200 caractères maximum)"],
    [{ ...LOCAL, duration: -1 }, "Durée du média requise (nombre de secondes positif)"],
    [{ ...LOCAL, kind: "image" }, "Type de média requis : audio ou video"],
  ];
  for (const [body, message] of cases) {
    const response = await t.json("POST", "/api/library/local", { cookie, body });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).message, message);
  }
  const form = await fetch(t.base + "/api/library/local", {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: "title=x",
  });
  assert.equal(form.status, 415);
  assert.equal(t.db.all(LibraryItem).length, 0);
});

/* --- Liste et isolement des comptes ---------------------------------------- */

test("liste : la plus récente d'abord, pagination, recherche par titre (caractères spéciaux sans danger)", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  for (const title of ["Heat", "Ronin", "Heat (version longue)"]) {
    await t.json("POST", "/api/library/local", { cookie, body: { ...LOCAL, title } });
  }

  const first = await list(cookie, "?limit=2");
  assert.deepEqual(first.items.map((item) => item.title), ["Heat (version longue)", "Ronin"]);
  assert.deepEqual([first.total, first.pages], [3, 2]);
  assert.deepEqual((await list(cookie, "?limit=2&page=2")).items.map((item) => item.title), ["Heat"]);

  assert.deepEqual((await list(cookie, "?q=heat")).items.map((item) => item.title), ["Heat (version longue)", "Heat"]);
  assert.deepEqual((await list(cookie, "?q=(version")).items.map((item) => item.title), ["Heat (version longue)"]);
  assert.deepEqual((await list(cookie, "?q=.*")).items, []); // pas une expression régulière
});

test("liste : ?source=upload ou ?source=local pour une seule sorte d'élément (autre valeur ignorée)", async () => {
  const { cookie } = await accountWithSong("Reese");
  await t.json("POST", "/api/library/local", { cookie, body: LOCAL });

  const titles = async (query) => (await list(cookie, query)).items.map((item) => item.title);
  assert.deepEqual(await titles("?source=upload"), ["La chanson"]);
  assert.deepEqual(await titles("?source=local"), ["Film du soir"]);
  assert.deepEqual(await titles("?source=autre"), ["Film du soir", "La chanson"]);
  const uploads = await list(cookie, "?source=upload");
  assert.equal(uploads.total, 1);
  assert.ok(uploads.usedBytes > 0); // l'espace utilisé reste celui de tout le compte
});

test("renommer : nouveau titre (sans espaces autour), titre vide ou trop long refusé, élément d'un autre compte 404", async () => {
  const { cookie, item } = await accountWithSong("Reese");
  const rename = (who, id, body) => t.json("PATCH", `/api/library/${id}`, { cookie: who, body });

  const response = await rename(cookie, item.id, { title: "  Le tube  " });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).title, "Le tube");
  assert.deepEqual((await list(cookie)).items.map((entry) => entry.title), ["Le tube"]);

  for (const body of [{ title: "   " }, { title: "x".repeat(201) }, {}]) {
    const refused = await rename(cookie, item.id, body);
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).message, "Titre requis (200 caractères maximum)");
  }

  const { cookie: alex } = await t.register("Alex", PASSWORD);
  assert.equal((await rename(alex, item.id, { title: "Volé" })).status, 404);
  assert.equal((await rename(undefined, item.id, { title: "Sans session" })).status, 401);
  assert.deepEqual((await list(cookie)).items.map((entry) => entry.title), ["Le tube"]);
});

test("chacun sa bibliothèque : celle d'un autre compte est invisible, et son élément répond 404", async () => {
  const { item } = await accountWithSong("Reese");
  const { cookie: alex } = await t.register("Alex", PASSWORD);
  const host = await t.createRoom("Alex");

  assert.deepEqual((await list(alex)).items, []);
  assert.equal((await list(alex)).usedBytes, 0);
  for (const response of [await removeItem(alex, item.id), await addToRoom(alex, item.id, host.token)]) {
    assert.equal(response.status, 404);
    assert.equal((await response.json()).message, "Élément inconnu");
  }
  assert.equal((await removeItem(alex, "pas-un-identifiant")).status, 404);
  assert.equal(t.db.all(LibraryItem).length, 1);
  assert.equal(t.db.all(Media).length, 0);
});

/* --- Ajout à un salon ------------------------------------------------------ */

test("ajout à un salon : le média se lit, sans nouvel envoi ni nouveau fichier", async () => {
  const { cookie, item } = await accountWithSong("Reese", "ID3-mon-fichier");
  const host = await t.createRoom("Reese");
  const files = t.storedFiles();

  const response = await addToRoom(cookie, item.id, host.token);

  assert.equal(response.status, 201);
  const media = await response.json();
  assert.deepEqual(
    { source: media.source, title: media.title, kind: media.kind, size: media.size },
    { source: "upload", title: "La chanson", kind: "audio", size: item.size },
  );
  assert.deepEqual(t.storedFiles(), files); // aucun fichier de plus
  assert.equal(await streamed(host.token, media.id), "ID3-mon-fichier");

  // L'identifiant de l'élément de bibliothèque n'est jamais montré au salon.
  const room = await (await t.json("GET", "/api/media", { token: host.token })).json();
  assert.deepEqual(room.items.map((entry) => entry.id), [media.id]);
  // Rangé chez celui qui l'a ajouté (arborescence « Fichiers par participant »).
  assert.deepEqual(media.addedBy, { id: host.participant.id, name: "Reese" });
  assert.deepEqual(room.items[0].addedBy, { id: host.participant.id, name: "Reese" });
  for (const text of [JSON.stringify(media), JSON.stringify(room)]) {
    assert.equal(text.includes(item.id), false);
    assert.equal(text.includes("libraryItemId"), false);
  }
});

test("ajout : deux fois au même salon, un seul média (200) ; dans deux salons, un seul fichier", async () => {
  const { cookie, item } = await accountWithSong();
  const first = await t.createRoom("Reese");
  const second = await t.createRoom("Reese");

  const added = await (await addToRoom(cookie, item.id, first.token)).json();
  const again = await addToRoom(cookie, item.id, first.token);
  await addToRoom(cookie, item.id, second.token);

  assert.equal(again.status, 200);
  assert.equal((await again.json()).id, added.id);
  assert.equal(t.db.all(Media).length, 2);
  assert.equal(t.storedFiles().length, 1);
});

test("ajout : jeton de salon absent ou invalide (401), aucun média créé", async () => {
  const { cookie, item } = await accountWithSong();

  assert.equal((await addToRoom(cookie, item.id)).status, 401);
  assert.equal((await addToRoom(cookie, item.id, "jeton-invalide")).status, 401);
  assert.equal(t.db.all(Media).length, 0);
});

test("ajout d'un fichier local : média local du salon (chacun choisit sa copie)", async () => {
  const { cookie } = await t.register("Reese", PASSWORD);
  const item = await (await t.json("POST", "/api/library/local", { cookie, body: LOCAL })).json();
  const host = await t.createRoom("Reese");

  const media = await (await addToRoom(cookie, item.id, host.token)).json();

  assert.deepEqual([media.source, media.duration, media.originalName], ["local", 5423.5, "Films/heat.mkv"]);
  const url = await (await t.json("GET", `/api/media/${media.id}/url`, { token: host.token })).json();
  assert.equal(url.url, null);
});

/* --- Règles de suppression ------------------------------------------------- */

test("salon supprimé par l'hôte : le fichier de la bibliothèque reste, celui envoyé au salon part", async () => {
  const { cookie, item } = await accountWithSong("Reese", "ID3-a-garder");
  const host = await t.createRoom("Reese");
  await addToRoom(cookie, item.id, host.token);
  await t.upload(host.token, { file: mp3("ID3-du-salon", "salon.mp3") }); // envoi direct au salon
  assert.equal(t.storedFiles().length, 2);

  assert.equal((await deleteRoom(host)).status, 204);

  assert.equal(t.storedFiles().length, 1); // seul le fichier de la bibliothèque reste
  assert.equal(t.db.all(LibraryItem).length, 1);
  // Il se lit encore depuis un nouveau salon.
  const next = await t.createRoom("Reese");
  const media = await (await addToRoom(cookie, item.id, next.token)).json();
  assert.equal(await streamed(next.token, media.id), "ID3-a-garder");
});

test("média retiré du salon : seule la copie disparaît, le fichier de la bibliothèque reste", async () => {
  const { cookie, item } = await accountWithSong();
  const host = await t.createRoom("Reese");
  const media = await (await addToRoom(cookie, item.id, host.token)).json();

  const response = await t.json("DELETE", `/api/media/${media.id}`, { token: host.token });

  assert.equal(response.status, 204);
  assert.equal(t.storedFiles().length, 1);
  assert.equal((await list(cookie)).items.length, 1);
});

test("salon expiré (purge automatique) : le fichier de la bibliothèque reste", async () => {
  const { cookie, item } = await accountWithSong();
  const host = await t.createRoom("Reese");
  await addToRoom(cookie, item.id, host.token);

  const purged = await purgeExpiredRooms(t.storage, Date.now() + ROOM_TTL_MS + 60_000);

  assert.equal(purged.length, 1);
  assert.equal(t.db.all(Media).length, 0);
  assert.equal(t.storedFiles().length, 1);
  assert.equal(t.db.all(LibraryItem).length, 1);
});

test("élément supprimé : son fichier et ses copies dans tous les salons disparaissent, le lecteur se vide", async () => {
  const { cookie, item } = await accountWithSong();
  const first = await t.createRoom("Reese");
  const second = await t.createRoom("Reese");
  const media = await (await addToRoom(cookie, item.id, first.token)).json();
  await addToRoom(cookie, item.id, second.token);
  const other = await (await t.upload(first.token, { file: mp3("autre", "autre.mp3") })).json();

  const socket = await t.connect(first.token);
  const loaded = socket.until("playback:state", (state) => state.action === "load");
  await socket.command({ type: "load", mediaId: media.id });
  await loaded;
  const unloaded = socket.until("playback:state", (state) => state.action === "unload");

  const response = await removeItem(cookie, item.id);

  assert.equal(response.status, 204);
  assert.equal((await unloaded).playback, null);
  assert.deepEqual(t.db.all(Media).map((entry) => entry.id), [other.id]); // l'autre média du salon reste
  assert.equal(t.storedFiles().length, 1); // le fichier de l'autre média
  assert.equal(t.db.all(LibraryItem).length, 0);
});

test("suppression du compte : sa bibliothèque, ses fichiers et leurs copies partent avec lui", async () => {
  const { cookie, item } = await accountWithSong("Reese");
  await t.json("POST", "/api/library/local", { cookie, body: LOCAL });
  const { item: alexItem } = await accountWithSong("Alex", "ID3-alex");
  const host = await t.createRoom("Reese");
  await addToRoom(cookie, item.id, host.token);

  const response = await t.json("DELETE", "/api/auth/me", { cookie, body: { password: PASSWORD } });

  assert.equal(response.status, 204);
  assert.deepEqual(t.db.all(LibraryItem).map((entry) => entry.id), [alexItem.id]); // Alex garde la sienne
  assert.equal(t.db.all(Media).length, 0);
  assert.equal(t.storedFiles().length, 1);
  assert.equal(t.db.all(User).length, 1);
});

/* --- Quota ------------------------------------------------------------------
 * En dernier : une seconde application remplace la base simulée (voir
 * startTestApp).
 */

test("quota par compte : au-delà, 413 et rien n'est gardé ; un gros envoi est refusé avant d'être écrit", async (context) => {
  const small = await startTestApp({ library: { quotaBytes: 30 } });
  context.after(() => small.stop());
  const { cookie } = await small.register("Reese", PASSWORD);
  const { cookie: alex } = await small.register("Alex", PASSWORD);

  assert.equal((await libraryUpload(small, cookie, { file: mp3("x".repeat(20)) })).status, 201);
  const over = await libraryUpload(small, cookie, { file: mp3("y".repeat(20)) });
  assert.equal(over.status, 413);
  assert.equal((await over.json()).message, "Bibliothèque pleine (0 Mo par compte) : supprimez des éléments");

  // Content-Length annoncé bien au-delà du quota : refus avant Multer.
  const huge = await libraryUpload(small, cookie, { file: mp3("z".repeat(200_000)) });
  assert.equal(huge.status, 413);

  // Le quota est par compte : Alex peut encore envoyer.
  assert.equal((await libraryUpload(small, alex, { file: mp3("a".repeat(20)) })).status, 201);
  assert.equal(small.storedFiles().length, 2);
  const page = await (await small.json("GET", "/api/library", { cookie })).json();
  assert.deepEqual([page.usedBytes, page.quotaBytes, page.items.length], [20, 30, 1]);
});

test("message du quota : en Go quand c'est un nombre rond, sinon en Mo", async () => {
  const { quotaMessage } = await import("../src/routes/libraryRoutes.js");
  assert.equal(quotaMessage(2 * 1024 ** 3), "Bibliothèque pleine (2 Go par compte) : supprimez des éléments");
  assert.equal(quotaMessage(500 * 1024 ** 2), "Bibliothèque pleine (500 Mo par compte) : supprimez des éléments");
});
