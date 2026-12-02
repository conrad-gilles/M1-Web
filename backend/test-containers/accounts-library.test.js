import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import test, { after, before, describe } from 'node:test';
import { PASSWORD, bytesOf, client, group, named, sessionCookie, sha256, unique } from './helpers.js';

/*
 * Comptes et bibliothèque perso, de bout en bout : vraie base MongoDB (on y
 * regarde aussi directement), vrais fichiers de toutes sortes dans la
 * bibliothèque, cookies de session réels.
 */

const app = client();
let db;
before(async () => {
  await mongoose.connect(process.env.MONGODB_URI ?? 'mongodb://mongo:27017/sharing-platform-test');
  db = mongoose.connection.db;
});
after(() => mongoose.disconnect());

const me = (cookie) => app.json('GET', '/api/auth/me', { cookie });

describe('comptes : création et règles', () => {
  test('création : 201, compte public sans mot de passe, cookie de session httpOnly SameSite=Lax', async () => {
    const username = unique('Reese');
    const response = await app.json('POST', '/api/auth/register', { body: { username, password: PASSWORD } });
    assert.equal(response.status, 201);
    const { user } = await response.json();
    assert.deepEqual(Object.keys(user).sort(), ['avatarColor', 'createdAt', 'displayName', 'id', 'username']);
    assert.equal(user.displayName, username, 'le nom affiché est le pseudo tant qu’on n’en choisit pas un autre');
    assert.equal(user.avatarColor, 'teal');

    const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith('sp_session='));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Max-Age=2592000|Expires=/i, 'valable 30 jours');
    assert.equal(JSON.stringify(user).toLowerCase().includes('password'), false);
  });

  test('le mot de passe n’est jamais stocké en clair : empreinte bcrypt dans MongoDB', async () => {
    const { username } = await app.register();
    const stored = await db.collection('accounts').findOne({ usernameLower: username.toLowerCase() });
    assert.match(stored.passwordHash, /^\$2[aby]\$12\$/, 'bcrypt, 12 tours');
    assert.equal(JSON.stringify(stored).includes(PASSWORD), false);
  });

  test('pseudo : 3 à 20 caractères A-Z a-z 0-9 _ - ; le reste est refusé', async () => {
    for (const username of ['ab', 'a'.repeat(21), 'élodie', 'a b c', '../etc', '<script>', 'pseudo!', '', '日本語', 'a'.repeat(100)]) {
      const response = await app.json('POST', '/api/auth/register', { body: { username, password: PASSWORD } });
      assert.equal(response.status, 400, JSON.stringify(username));
    }
    for (const username of ['abc', 'a'.repeat(20), 'Under_score-1']) {
      const name = username.length === 20 ? unique('x') : `${username}${unique('z').slice(-6)}`.slice(0, 20);
      assert.equal((await app.json('POST', '/api/auth/register', { body: { username: name, password: PASSWORD } })).status, 201, name);
    }
  });

  test('mot de passe : 8 caractères au moins (un emoji compte pour un), 72 octets au plus', async () => {
    const attempt = async (password) =>
      (await app.json('POST', '/api/auth/register', { body: { username: unique('pw'), password } })).status;
    assert.equal(await attempt('1234567'), 400);
    assert.equal(await attempt('12345678'), 201);
    assert.equal(await attempt('🎬'.repeat(8)), 201);
    assert.equal(await attempt('a'.repeat(72)), 201);
    assert.equal(await attempt('a'.repeat(73)), 400);
    assert.equal(await attempt('é'.repeat(37)), 400, '74 octets');
    assert.equal(await attempt(''), 400);
  });

  test('pseudo déjà pris, sans tenir compte des majuscules : 409', async () => {
    const { username } = await app.register(unique('Camille'));
    for (const variant of [username, username.toUpperCase(), username.toLowerCase()]) {
      const response = await app.json('POST', '/api/auth/register', { body: { username: variant, password: PASSWORD } });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).message, 'Ce pseudo est déjà pris');
    }
  });

  test('deux créations simultanées du même pseudo : une seule réussit', async () => {
    const username = unique('Race');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => app.json('POST', '/api/auth/register', { body: { username, password: PASSWORD } })),
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
    assert.equal(await db.collection('accounts').countDocuments({ usernameLower: username.toLowerCase() }), 1);
  });

  test('corps absent, mal formé ou de mauvais types : 400 ou 415, jamais 500', async () => {
    for (const body of [undefined, {}, { username: 5, password: 5 }, { username: ['a'], password: ['b'] }, { username: null, password: null }]) {
      const response = await app.json('POST', '/api/auth/register', body === undefined ? {} : { body });
      assert.ok([400, 415].includes(response.status), `${JSON.stringify(body)} → ${response.status}`);
    }
    const form = await fetch(`${app.base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `username=${unique('form')}&password=${PASSWORD}`,
    });
    assert.equal(form.status, 415, 'JSON seulement (protection contre les envois de formulaires d’un autre site)');
  });
});

describe('comptes : session', () => {
  test('connexion : pseudo sans tenir compte des majuscules ; mauvais mot de passe et pseudo inconnu ont la même réponse', async () => {
    const { username } = await app.register();
    const ok = await app.login(username.toUpperCase());
    assert.equal(ok.response.status, 200);
    assert.ok(ok.cookie);

    const wrongPassword = await app.login(username, 'pas-le-bon-mot-de-passe');
    const unknown = await app.login(unique('inconnu'), 'pas-le-bon-mot-de-passe');
    assert.equal(wrongPassword.response.status, 401);
    assert.equal(unknown.response.status, 401);
    assert.deepEqual(await wrongPassword.response.json(), await unknown.response.json(), 'rien ne révèle quels pseudos existent');
  });

  test('GET /auth/me : 401 sans cookie, avec un cookie falsifié ou d’un autre secret', async () => {
    const { cookie } = await app.register();
    assert.equal((await me(cookie)).status, 200);
    assert.equal((await me(undefined)).status, 401);
    assert.equal((await me('sp_session=n-importe-quoi')).status, 401);
    assert.equal((await me(`${cookie}x`)).status, 401);
    const [head, payload, signature] = cookie.replace('sp_session=', '').split('.');
    assert.equal((await me(`sp_session=${head}.${payload}.${signature.split('').reverse().join('')}`)).status, 401);
  });

  test('déconnexion : le cookie est effacé', async () => {
    const { cookie } = await app.register();
    const response = await app.json('POST', '/api/auth/logout', { cookie, body: {} });
    assert.equal(response.status, 204);
    assert.match(response.headers.getSetCookie().join(';'), /sp_session=;|Max-Age=0|Expires=Thu, 01 Jan 1970/i);
  });

  test('injection NoSQL ({"$ne": ""}) à la connexion : jamais connecté', async () => {
    const { username } = await app.register();
    for (const body of [
      { username: { $ne: '' }, password: { $ne: '' } },
      { username, password: { $ne: '' } },
      { username: { $regex: '.*' }, password: PASSWORD },
      { username: { $gt: '' }, password: PASSWORD },
    ]) {
      const response = await app.json('POST', '/api/auth/login', { body });
      assert.ok([400, 401].includes(response.status), `${JSON.stringify(body)} → ${response.status}`);
      assert.equal(sessionCookie(response), null);
    }
  });

  test('plusieurs sessions en même temps (deux navigateurs), chacune valable', async () => {
    const { username, cookie } = await app.register();
    const second = await app.login(username);
    assert.equal((await me(cookie)).status, 200);
    assert.equal((await me(second.cookie)).status, 200);
  });
});

describe('profil, mot de passe, suppression', () => {
  test('profil : nom affiché (30 au plus, HTML gardé tel quel) et couleur ; rien à modifier ou valeur invalide : 400', async () => {
    const { cookie } = await app.register();
    const patch = (body) => app.json('PATCH', '/api/auth/me', { cookie, body });

    const ok = await (await patch({ displayName: '  <b>Éloïse</b> 🎬  ', avatarColor: 'purple' })).json();
    assert.equal(ok.user.displayName, '<b>Éloïse</b> 🎬');
    assert.equal(ok.user.avatarColor, 'purple');
    assert.equal((await (await me(cookie)).json()).user.avatarColor, 'purple');

    assert.equal((await patch({})).status, 400);
    assert.equal((await patch({ avatarColor: 'rainbow' })).status, 400);
    assert.equal((await patch({ displayName: 'x'.repeat(31) })).status, 400);
    assert.equal((await patch({ displayName: 42 })).status, 400);
    assert.equal((await patch({ username: 'autre', displayName: 'ok' })).status, 200);
    assert.notEqual((await (await me(cookie)).json()).user.username, 'autre', 'le pseudo ne change jamais');
    assert.equal((await patch({ displayName: '' })).status, 200, 'un nom vide revient au pseudo');
  });

  test('nom du profil dans un salon : le badge « compte » suit la session à l’entrée, pas le corps de la requête', async () => {
    const { cookie } = await app.register();
    const withAccount = await app.joinRoom((await app.createRoom('Hôte')).room.code, 'Zoé', cookie);
    assert.equal(withAccount.participant.account, true);
    const forged = await app.json('POST', `/api/rooms/${(await app.createRoom('H')).room.code}/join`, {
      body: { name: 'Faux', account: true, userId: 'x' },
    });
    assert.equal((await forged.json()).participant.account, false);
    const staleCookie = await app.json('POST', `/api/rooms/${(await app.createRoom('H2')).room.code}/join`, {
      body: { name: 'Périmé' },
      cookie: 'sp_session=expire',
    });
    assert.equal(staleCookie.status, 200, 'un cookie invalide n’empêche pas d’entrer comme invité');
  });

  test('nouveau mot de passe : actuel exigé, les AUTRES sessions sont fermées, celle-ci reste connectée', async () => {
    const { username, cookie } = await app.register();
    const other = (await app.login(username)).cookie;
    const change = (current, next) => app.json('POST', '/api/auth/password', { cookie, body: { current, next } });

    assert.equal((await change('faux-mot-de-passe', 'nouveau-mot-de-passe')).status, 403);
    assert.equal((await change(PASSWORD, 'court')).status, 400);
    const ok = await change(PASSWORD, 'nouveau-mot-de-passe');
    assert.equal(ok.status, 200);
    const renewed = sessionCookie(ok);

    assert.equal((await me(other)).status, 401, 'l’autre navigateur est déconnecté');
    assert.equal((await me(cookie)).status, 401, 'l’ancien cookie aussi');
    assert.equal((await me(renewed)).status, 200, 'le cookie renouvelé fonctionne');
    assert.equal((await app.login(username, PASSWORD)).response.status, 401);
    assert.equal((await app.login(username, 'nouveau-mot-de-passe')).response.status, 200);
  });

  test('suppression du compte : mot de passe exigé ; ensuite le pseudo est libre, la bibliothèque et ses fichiers ont disparu', async () => {
    const { username, cookie } = await app.register();
    const item = await (await app.uploadLibrary(cookie, named('tone.mp3'))).json();
    assert.equal(await db.collection('library').countDocuments({ title: item.title, userId: new mongoose.Types.ObjectId((await (await me(cookie)).json()).user.id) }), 1);

    assert.equal((await app.json('DELETE', '/api/auth/me', { cookie, body: { password: 'faux-mot-de-passe' } })).status, 403);
    assert.equal((await me(cookie)).status, 200, 'un mot de passe faux ne supprime rien');
    assert.equal((await app.json('DELETE', '/api/auth/me', { cookie, body: { password: PASSWORD } })).status, 204);

    assert.equal((await me(cookie)).status, 401);
    assert.equal((await app.login(username)).response.status, 401);
    assert.equal(await db.collection('library').countDocuments({ _id: new mongoose.Types.ObjectId(item.id) }), 0);
    assert.equal((await app.json('POST', '/api/auth/register', { body: { username, password: PASSWORD } })).status, 201);
  });
});

describe('bibliothèque perso : envoi de fichiers réels', () => {
  /** Formats acceptés par la bibliothèque : les mêmes que ceux des salons. */
  const accepted = group('audio', 'video', 'names').filter((e) => e.expect === 'upload');
  const refused = group('unsupported', 'not-media', 'convert').filter((e) => e.expect !== 'upload');

  for (const entry of accepted.filter((e) => e.file.length < 40)) {
    test(`${entry.file} : gardé, listé, relu à l’identique`, async () => {
      const { cookie } = await app.register();
      const bytes = bytesOf(entry);
      const response = await app.uploadLibrary(cookie, entry, {}, bytes);
      assert.equal(response.status, 201, await response.clone().text());
      const item = await response.json();
      assert.equal(item.source, 'upload');
      assert.equal(item.kind, entry.kind);
      assert.equal(item.size, bytes.length);
      assert.equal(JSON.stringify(item).includes('storageKey'), false);

      const room = await app.createRoom('Alex', cookie);
      const added = await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: room.token, body: {} });
      assert.equal(added.status, 201);
      const media = await added.json();
      const full = await app.stream(room.token, media.id);
      assert.equal(sha256(Buffer.from(await full.arrayBuffer())), sha256(bytes));
    });
  }

  for (const entry of refused) {
    test(`${entry.file} : refusé (400), rien n’est gardé`, async () => {
      const { cookie } = await app.register();
      const response = await app.uploadLibrary(cookie, entry);
      assert.equal(response.status, 400);
      assert.equal((await (await app.json('GET', '/api/library', { cookie })).json()).total, 0);
    });
  }

  test('liste : la plus récente d’abord, pagination, recherche par titre, source=upload|local, espace utilisé', async () => {
    const { cookie } = await app.register();
    const files = ['tone.mp3', 'tone.wav', 'tone.ogg', 'tone.m4a', 'clip-h264-aac.mp4'];
    for (const file of files) await app.uploadLibrary(cookie, named(file), { title: `Titre ${file}` });
    await app.json('POST', '/api/library/local', {
      cookie,
      body: { title: 'Film local', duration: 5400, kind: 'video', originalName: 'film.mkv', size: 2e9, lastModified: 1 },
    });

    const list = (query = '') => app.json('GET', `/api/library${query}`, { cookie }).then((r) => r.json());
    const first = await list('?limit=4');
    assert.equal(first.total, 6);
    assert.equal(first.pages, 2);
    assert.equal(first.items[0].title, 'Film local', 'la plus récente d’abord');
    assert.deepEqual((await list('?limit=4&page=2')).items.length, 2);
    assert.deepEqual((await list('?source=local')).items.map((i) => i.title), ['Film local']);
    assert.equal((await list('?source=upload')).total, 5);
    assert.deepEqual((await list('?q=tone.wav')).items.map((i) => i.title), ['Titre tone.wav']);
    assert.equal((await list('?q=.*')).total, 0, 'la recherche n’est pas une expression régulière');
    assert.equal((await list('?q=(')).total, 0, 'caractères spéciaux sans danger');
    const used = (await list()).usedBytes;
    const expected = files.reduce((sum, f) => sum + bytesOf(named(f)).length, 0);
    assert.equal(used, expected, 'seuls les fichiers envoyés comptent dans l’espace utilisé (pas le fichier local)');
  });

  test('renommer, ajouter à deux salons (un seul fichier), supprimer : les copies partent des deux salons', async () => {
    const { cookie } = await app.register();
    const item = await (await app.uploadLibrary(cookie, named('tone.mp3'), { title: 'Original' })).json();
    const rename = await app.json('PATCH', `/api/library/${item.id}`, { cookie, body: { title: '  Renommé  ' } });
    assert.equal((await rename.json()).title, 'Renommé');

    const one = await app.createRoom('Alex', cookie);
    const two = await app.createRoom('Alex', cookie);
    const inOne = await (await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: one.token, body: {} })).json();
    const inTwo = await (await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: two.token, body: {} })).json();
    assert.equal(inOne.title, 'Renommé');
    assert.equal(inOne.addedBy.name, 'Alex');
    const again = await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: one.token, body: {} });
    assert.equal(again.status, 200, 'déjà dans ce salon : le même média');
    assert.equal((await again.json()).id, inOne.id);

    assert.equal((await app.json('DELETE', `/api/library/${item.id}`, { cookie, body: {} })).status, 204);
    assert.equal((await app.mediaList(one.token)).length, 0);
    assert.equal((await app.mediaList(two.token)).length, 0);
    assert.equal((await app.json('GET', `/api/media/${inTwo.id}/url`, { token: two.token })).status, 404);
  });

  test('le salon fermé garde le fichier de la bibliothèque ; un fichier envoyé au salon, lui, part avec le salon', async () => {
    const { cookie } = await app.register();
    const item = await (await app.uploadLibrary(cookie, named('tone.mp3'))).json();
    const room = await app.createRoom('Alex', cookie);
    const copy = await (await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: room.token, body: {} })).json();
    await app.json('DELETE', '/api/rooms/current', { token: room.token, headers: { 'x-host-token': room.hostToken } });

    const next = await app.createRoom('Alex', cookie);
    const again = await (await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: next.token, body: {} })).json();
    const full = await app.stream(next.token, again.id);
    assert.equal(full.status, 200, 'le fichier de la bibliothèque a survécu au salon');
    assert.notEqual(again.id, copy.id);
  });

  test('fichier local : métadonnées seulement ; ajouté à un salon, il reste « local » (chacun choisit sa copie)', async () => {
    const { cookie } = await app.register();
    const declared = await app.json('POST', '/api/library/local', {
      cookie,
      body: { title: 'Série ép. 3', duration: 2580, kind: 'video', originalName: 'Saison 1/ep03.mkv', size: 5e8, lastModified: 1_700_000_000_000, folder: 'Série' },
    });
    assert.equal(declared.status, 201);
    const item = await declared.json();
    assert.equal(item.source, 'local');
    assert.equal(item.originalName, 'Saison 1/ep03.mkv');
    assert.equal((await (await app.json('GET', '/api/library', { cookie })).json()).usedBytes, 0, 'ne compte pas dans le quota');
    const room = await app.createRoom('Alex', cookie);
    const media = await (await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie, token: room.token, body: {} })).json();
    assert.equal(media.source, 'local');
    assert.equal(media.duration, 2580);
  });

  test('chacun sa bibliothèque : l’élément d’un autre compte répond 404 (jamais 403), et ne se renomme ni ne se supprime', async () => {
    const owner = await app.register();
    const intruder = await app.register();
    const item = await (await app.uploadLibrary(owner.cookie, named('tone.mp3'))).json();
    const room = await app.createRoom('Eve', intruder.cookie);
    assert.deepEqual((await (await app.json('GET', '/api/library', { cookie: intruder.cookie })).json()).items, []);
    for (const response of [
      await app.json('PATCH', `/api/library/${item.id}`, { cookie: intruder.cookie, body: { title: 'volé' } }),
      await app.json('DELETE', `/api/library/${item.id}`, { cookie: intruder.cookie, body: {} }),
      await app.json('POST', `/api/library/${item.id}/add-to-room`, { cookie: intruder.cookie, token: room.token, body: {} }),
    ]) {
      assert.equal(response.status, 404);
      assert.equal((await response.json()).message, 'Élément inconnu');
    }
    assert.equal((await (await app.json('GET', '/api/library', { cookie: owner.cookie })).json()).total, 1);
  });

  test('sans session : toutes les routes de la bibliothèque répondent 401, même avec un jeton de salon', async () => {
    const room = await app.createRoom('Alex');
    const id = '64b0000000000000000000aa';
    for (const [method, url, body] of [
      ['GET', '/api/library'],
      ['POST', '/api/library/local', { title: 'x', duration: 1, kind: 'audio' }],
      ['PATCH', `/api/library/${id}`, { title: 'x' }],
      ['DELETE', `/api/library/${id}`, {}],
      ['POST', `/api/library/${id}/add-to-room`, {}],
    ]) {
      const response = await app.json(method, url, { token: room.token, body });
      assert.equal(response.status, 401, `${method} ${url}`);
    }
    assert.equal((await app.uploadLibrary(undefined, named('tone.mp3'), {}, undefined, { authorization: `Bearer ${room.token}` })).status, 401);
  });

  test('envoi demandé par un autre site (Sec-Fetch-Site: cross-site) : 403, rien n’est gardé', async () => {
    const { cookie } = await app.register();
    const response = await app.uploadLibrary(cookie, named('tone.mp3'), {}, undefined, { 'sec-fetch-site': 'cross-site' });
    assert.equal(response.status, 403);
    assert.equal((await (await app.json('GET', '/api/library', { cookie })).json()).total, 0);
  });

  test('titre de renommage : vide, blanc ou trop long refusé ; Unicode accepté', async () => {
    const { cookie } = await app.register();
    const item = await (await app.uploadLibrary(cookie, named('tone.mp3'))).json();
    const rename = (title) => app.json('PATCH', `/api/library/${item.id}`, { cookie, body: { title } });
    for (const title of ['', '   ', 'x'.repeat(201), undefined, 5, null]) assert.equal((await rename(title)).status, 400, JSON.stringify(title));
    assert.equal((await rename('日本語 🎵 été')).status, 200);
  });
});
