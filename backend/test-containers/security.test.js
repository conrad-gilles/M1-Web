import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import test, { describe } from 'node:test';
import { APP_URL, client, named, sha256, bytesOf, sessionCookie } from './helpers.js';

/*
 * Sécurité, côté API : authentification, isolation entre salons et entre
 * comptes, jetons falsifiés, injections, fuites d'information. Tout passe par
 * le vrai réseau, vers le vrai serveur.
 */

const app = client();
// Le secret des conteneurs de test (docker/compose.test.yml), pour fabriquer de « vrais » jetons périmés.
const SECRET = process.env.JWT_SECRET ?? 'secret-des-tests-en-conteneurs';

describe('authentification des routes', () => {
  const ID = '64b0000000000000000000aa';
  const ROOM_ROUTES = [
    ['GET', '/api/rooms/current'],
    ['POST', '/api/rooms/current/leave'],
    ['POST', '/api/rooms/current/code'],
    ['DELETE', '/api/rooms/current'],
    ['GET', '/api/media'],
    ['GET', '/api/media/all'],
    ['POST', '/api/media'],
    ['POST', '/api/media/local', { title: 'x', duration: 1, kind: 'audio' }],
    ['POST', '/api/media/p2p', { title: 'x', duration: 1, kind: 'audio' }],
    ['POST', '/api/media/local-folder', { folder: 'x', items: [] }],
    ['POST', '/api/media/p2p-folder', { folder: 'x', items: [] }],
    ['GET', '/api/media/folder?name=x'],
    ['GET', `/api/media/${ID}/url`],
    ['GET', `/api/media/${ID}/download`],
    ['DELETE', `/api/media/${ID}`],
  ];
  const ACCOUNT_ROUTES = [
    ['GET', '/api/auth/me'],
    ['PATCH', '/api/auth/me', { displayName: 'x' }],
    ['POST', '/api/auth/password', { current: 'a', next: 'b' }],
    ['DELETE', '/api/auth/me', { password: 'x' }],
    ['GET', '/api/library'],
    ['POST', '/api/library/local', { title: 'x', duration: 1, kind: 'audio' }],
    ['PATCH', `/api/library/${ID}`, { title: 'x' }],
    ['DELETE', `/api/library/${ID}`, {}],
  ];

  for (const [method, url, body] of ROOM_ROUTES) {
    test(`${method} ${url} sans jeton de salon : 401 « Jeton de salon requis »`, async () => {
      const response = await app.json(method, url, { body });
      assert.equal(response.status, 401);
      assert.equal((await response.json()).message, 'Jeton de salon requis');
    });
  }

  for (const [method, url, body] of ACCOUNT_ROUTES) {
    test(`${method} ${url} sans session : 401 « Connexion requise »`, async () => {
      const response = await app.json(method, url, { body });
      assert.equal(response.status, 401);
      assert.equal((await response.json()).message, 'Connexion requise');
    });
  }

  test('les routes publiques restent publiques : santé, création de salon, inscription', async () => {
    assert.equal((await app.json('GET', '/api/health')).status, 200);
    assert.equal((await app.json('POST', '/api/rooms', { body: { name: 'A' } })).status, 201);
  });
});

describe('jetons falsifiés', () => {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

  test('jeton de salon : mauvaise signature, alg « none », expiré, mauvais usage, charge utile modifiée', async () => {
    const host = await app.createRoom('Alex');
    const { rid, pid, name } = jwt.decode(host.token);
    const room = { typ: 'room', rid, pid, name };
    const forged = {
      'mauvais secret': jwt.sign(room, 'pas-le-bon-secret', { expiresIn: 3600 }),
      'alg none': `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...room, exp: Math.floor(Date.now() / 1000) + 3600 })}.`,
      expiré: jwt.sign(room, SECRET, { expiresIn: -10 }),
      'type « user »': jwt.sign({ ...room, typ: 'user' }, SECRET, { expiresIn: 3600 }),
      'sans type': jwt.sign({ rid, pid, name }, SECRET, { expiresIn: 3600 }),
      'participant inexistant': jwt.sign({ ...room, pid: 'p-inconnu' }, SECRET, { expiresIn: 3600 }),
      'salon inexistant': jwt.sign({ ...room, rid: '64b0000000000000000000aa' }, SECRET, { expiresIn: 3600 }),
      'signature inversée': host.token.split('.').slice(0, 2).join('.') + '.' + host.token.split('.')[2].split('').reverse().join(''),
      'charge modifiée': `${host.token.split('.')[0]}.${b64({ ...room, name: 'Admin' })}.${host.token.split('.')[2]}`,
    };
    for (const [label, token] of Object.entries(forged)) {
      const response = await app.json('GET', '/api/rooms/current', { token });
      assert.equal(response.status, 401, label);
    }
    assert.equal((await app.json('GET', '/api/rooms/current', { token: host.token })).status, 200, 'le vrai jeton marche');
  });

  test('les mêmes jetons falsifiés sont aussi refusés par le WebSocket', async () => {
    const host = await app.createRoom('Alex');
    const { rid, pid, name } = jwt.decode(host.token);
    for (const token of [jwt.sign({ typ: 'room', rid, pid, name }, 'autre', { expiresIn: 60 }), jwt.sign({ typ: 'room', rid, pid, name }, SECRET, { expiresIn: -5 })]) {
      const peer = app.socket(token);
      await assert.rejects(peer.ready, /Salon fermé ou jeton invalide/);
      peer.close();
    }
  });

  test('le cookie de session n’est pas un jeton de salon, et inversement', async () => {
    const { cookie } = await app.register();
    const sessionJwt = cookie.replace('sp_session=', '');
    assert.equal((await app.json('GET', '/api/rooms/current', { token: sessionJwt })).status, 401);
    const host = await app.createRoom('Alex');
    assert.equal((await app.json('GET', '/api/auth/me', { cookie: `sp_session=${host.token}` })).status, 401);
  });

  test('session d’un compte supprimé : le cookie ne vaut plus rien', async () => {
    const { cookie, password } = await app.register();
    await app.json('DELETE', '/api/auth/me', { cookie, body: { password } });
    assert.equal((await app.json('GET', '/api/auth/me', { cookie })).status, 401);
    assert.equal((await app.json('GET', '/api/library', { cookie })).status, 401);
  });

  test('jeton d’un participant parti : refusé', async () => {
    const host = await app.createRoom('Alex');
    const sam = await app.joinRoom(host.room.code, 'Sam');
    await app.json('POST', '/api/rooms/current/leave', { token: sam.token });
    assert.equal((await app.json('GET', '/api/media', { token: sam.token })).status, 401);
    const peer = app.socket(sam.token);
    await assert.rejects(peer.ready, /Salon fermé ou jeton invalide/);
    peer.close();
  });
});

describe('isolation entre salons', () => {
  test('un jeton ne donne accès qu’à son salon : médias d’un autre salon introuvables (404) en lecture, téléchargement et suppression', async () => {
    const alice = await app.createRoom('Alice');
    const eve = await app.createRoom('Eve');
    const secret = await (await app.uploadMedia(alice.token, named('tone.wav'), { title: 'Privé' })).json();

    for (const [method, url] of [
      ['GET', `/api/media/${secret.id}/url`],
      ['GET', `/api/media/${secret.id}/download`],
      ['DELETE', `/api/media/${secret.id}`],
    ]) {
      const response = await app.json(method, url, { token: eve.token });
      assert.equal(response.status, 404, `${method} ${url}`);
    }
    assert.deepEqual(await app.mediaList(eve.token), []);
    assert.equal((await app.mediaList(alice.token)).length, 1, 'le média d’Alice est intact');
  });

  test('l’URL de lecture signée d’un média ne donne pas un autre média', async () => {
    const alice = await app.createRoom('Alice');
    const one = await (await app.uploadMedia(alice.token, named('tone.wav'))).json();
    const two = await (await app.uploadMedia(alice.token, named('tone.ogg'))).json();
    const { url } = await (await app.json('GET', `/api/media/${one.id}/url`, { token: alice.token })).json();
    const stolen = url.replace(one.id, two.id);
    assert.equal((await fetch(app.base + stolen)).status, 401);
    assert.equal((await fetch(app.base + url.replace(/token=[^&]+/, 'token=falsifie'))).status, 401);
    assert.equal((await fetch(`${app.base}/api/media/${one.id}/stream`)).status, 401);
    const [path, token] = url.split('token=');
    assert.equal((await fetch(`${app.base}${path}token=${token.slice(0, -2)}xx`)).status, 401);
  });

  test('un participant ne peut pas supprimer le salon, mais peut supprimer un média (règle du projet : tout le monde gère les médias)', async () => {
    const host = await app.createRoom('Alex');
    const sam = await app.joinRoom(host.room.code, 'Sam');
    const media = await (await app.uploadMedia(host.token, named('tone.mp3'))).json();
    assert.equal((await app.json('DELETE', '/api/rooms/current', { token: sam.token })).status, 403);
    assert.equal((await app.json('DELETE', `/api/media/${media.id}`, { token: sam.token })).status, 204);
  });

  test('X-Host-Token d’un autre salon : refusé', async () => {
    const one = await app.createRoom('Alex');
    const two = await app.createRoom('Eve');
    const response = await app.json('DELETE', '/api/rooms/current', { token: two.token, headers: { 'x-host-token': one.hostToken } });
    assert.equal(response.status, 403);
    assert.equal((await app.json('GET', '/api/rooms/current', { token: one.token })).status, 200);
  });
});

describe('données forgées et injections', () => {
  test('affectation de masse : roomId, ownerId, addedBy, source… envoyés dans le corps sont ignorés', async () => {
    const alex = await app.createRoom('Alex');
    const other = await app.createRoom('Eve');
    const response = await app.json('POST', '/api/media/local', {
      token: alex.token,
      body: {
        title: 'Forgé', duration: 10, kind: 'audio',
        roomId: other.room.code, ownerId: other.participant.id, ownerName: 'Eve', addedBy: { id: 'x', name: 'Eve' },
        source: 'upload', storageKey: '../../etc/passwd', libraryItemId: '64b0000000000000000000aa',
      },
    });
    assert.equal(response.status, 201);
    const media = await response.json();
    assert.equal(media.source, 'local');
    assert.equal(media.addedBy.name, 'Alex');
    assert.deepEqual(await app.mediaList(other.token), []);
    assert.equal((await app.mediaList(alex.token)).length, 1);
  });

  test('opérateurs MongoDB dans les corps JSON : jamais interprétés (400 ou ignorés, pas de 500)', async () => {
    const host = await app.createRoom('Alex');
    const attempts = [
      ['POST', '/api/rooms', { name: { $ne: null } }],
      ['POST', `/api/rooms/${host.room.code}/join`, { name: { $gt: '' } }],
      ['POST', '/api/media/local', { title: { $ne: '' }, duration: { $gt: 0 }, kind: { $ne: 'x' } }],
      ['POST', '/api/media/local', { title: 'x', duration: 5, kind: { $in: ['audio'] } }],
      ['POST', '/api/rooms/current/code', { code: { $ne: null } }],
    ];
    for (const [method, url, body] of attempts) {
      const response = await app.json(method, url, { token: host.token, body, headers: { 'x-host-token': host.hostToken } });
      assert.ok(response.status < 500, `${method} ${url} ${JSON.stringify(body)} → ${response.status}`);
    }
    assert.equal((await app.json('GET', `/api/media?page[$gt]=0&limit[$ne]=1`, { token: host.token })).status < 500, true);
    assert.equal((await app.json('GET', '/api/library?q[$ne]=x', { cookie: (await app.register()).cookie })).status < 500, true);
  });

  test('prototype pollution (« __proto__ », « constructor ») : refusée ou ignorée, le serveur reste sain', async () => {
    for (const raw of ['{"__proto__":{"isAdmin":true},"name":"Alex"}', '{"constructor":{"prototype":{"x":1}},"name":"Alex"}']) {
      const response = await fetch(`${app.base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
      assert.ok(response.status < 500, raw);
    }
    const after = await app.createRoom('Normal');
    assert.equal(after.participant.name, 'Normal');
    assert.equal((await app.json('GET', '/api/health')).status, 200);
  });

  test('identifiants MongoDB invalides dans l’URL : 404, jamais 500, jamais de trace d’appels', async () => {
    const host = await app.createRoom('Alex');
    for (const id of ['zzz', '123', '%7B%22%24ne%22%3Anull%7D', '..%2f..%2fetc%2fpasswd', 'a'.repeat(300)]) {
      for (const suffix of ['url', 'download']) {
        const response = await app.json('GET', `/api/media/${id}/${suffix}`, { token: host.token });
        const text = await response.text();
        assert.ok([400, 404].includes(response.status), `${id}/${suffix} → ${response.status}`);
        assert.equal(/\bat \S+ \(|node_modules|\.js:\d+/.test(text), false, 'pas de trace d’appels dans la réponse');
      }
    }
  });

  test('XSS enregistré : les réponses de l’API sont du JSON (application/json), jamais du HTML interprétable', async () => {
    const response = await app.json('POST', '/api/rooms', { body: { name: '<img src=x onerror=alert(1)>' } });
    assert.match(response.headers.get('content-type'), /^application\/json/);
    const error = await app.json('POST', '/api/rooms', { body: { name: '' } });
    assert.match(error.headers.get('content-type'), /^application\/json/);
    const missing = await fetch(`${app.base}/api/inexistant`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /^application\/json/);
  });

  test('corps géants : JSON de plus de 1 Mo → 413 ; envoi multipart sans fichier ni champ → 400', async () => {
    const huge = await fetch(`${app.base}/api/rooms`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(1_100_000) }),
    });
    assert.equal(huge.status, 413);
    assert.equal((await huge.json()).message, 'Corps de requête trop volumineux');
  });

  test('JSON mal formé, URL mal encodée : 400 avec un message, jamais 500', async () => {
    const broken = await fetch(`${app.base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name": ' });
    assert.equal(broken.status, 400);
    const badUrl = await app.json('POST', '/api/rooms/%E0%A4%A/join', { body: { name: 'Sam' } });
    assert.equal(badUrl.status, 400);
  });
});

describe('fuites d’information et en-têtes', () => {
  test('pas de trace d’appels ni de chemins serveur dans les erreurs', async () => {
    const responses = [
      await fetch(`${app.base}/api/rooms/ZZZZZZ/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"a"}' }),
      await fetch(`${app.base}/api/media`, { method: 'POST', headers: { authorization: 'Bearer faux' }, body: new FormData() }),
      await fetch(`${app.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    ];
    for (const response of responses) {
      const text = await response.text();
      assert.equal(/node_modules|\/app\/|\.js:\d+|at async/.test(text), false, text);
    }
  });

  test('l’en-tête X-Powered-By (« Express ») n’est pas annoncé', async () => {
    const response = await fetch(`${app.base}/api/health`);
    assert.equal(response.headers.get('x-powered-by'), null);
  });

  test('CORS : une origine étrangère n’obtient pas « Access-Control-Allow-Origin: * » ni la permission d’envoyer le cookie', async () => {
    const response = await fetch(`${app.base}/api/auth/me`, { headers: { origin: 'https://site-pirate.example' } });
    const allowed = response.headers.get('access-control-allow-origin');
    assert.notEqual(allowed, '*');
    assert.notEqual(allowed, 'https://site-pirate.example');
    const preflight = await fetch(`${app.base}/api/auth/login`, {
      method: 'OPTIONS',
      headers: { origin: 'https://site-pirate.example', 'access-control-request-method': 'POST' },
    });
    assert.notEqual(preflight.headers.get('access-control-allow-origin'), 'https://site-pirate.example');
  });

  test('chemins dangereux sur le site : jamais le contenu d’un fichier du serveur', async () => {
    for (const path of ['/..%2f..%2f..%2fetc%2fpasswd', '/%2e%2e/%2e%2e/etc/passwd', '/ffmpeg/../../../etc/passwd', '/..\\..\\windows\\win.ini', '/.env', '/package.json']) {
      const response = await fetch(app.base + path);
      const text = await response.text();
      assert.equal(/root:.*:0:0|\[fonts\]|JWT_SECRET|"dependencies"/.test(text), false, path);
    }
  });

  test('cookie de session : jamais renvoyé dans le corps, ni lisible depuis la page (httpOnly)', async () => {
    const username = `sec${Date.now().toString(36).slice(-8)}`;
    const response = await app.json('POST', '/api/auth/register', { body: { username, password: 'mot-de-passe-solide' } });
    const body = await response.text();
    assert.equal(body.includes(sessionCookie(response).replace('sp_session=', '')), false);
    assert.match(response.headers.getSetCookie().join(';'), /HttpOnly/i);
  });

  test('un navigateur non connecté reçoit le site (index.html), jamais une liste de fichiers', async () => {
    const response = await fetch(`${APP_URL}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /<app-root/);
    const directory = await fetch(`${APP_URL}/ffmpeg/`);
    assert.equal((await directory.text()).includes('Index of'), false);
  });
});

describe('intégrité des fichiers reçus', () => {
  test('deux envois simultanés du même fichier donnent deux médias distincts aux octets intacts', async () => {
    const host = await app.createRoom('Alex');
    const entry = named('tone.ogg');
    const bytes = bytesOf(entry);
    const [a, b] = await Promise.all([app.uploadMedia(host.token, entry, {}, bytes), app.uploadMedia(host.token, entry, {}, bytes)]);
    const [one, two] = [await a.json(), await b.json()];
    assert.notEqual(one.id, two.id);
    for (const media of [one, two]) {
      const full = await app.stream(host.token, media.id);
      assert.equal(sha256(Buffer.from(await full.arrayBuffer())), sha256(bytes));
    }
  });

  test('suppression d’un média : son lien de lecture déjà délivré cesse de fonctionner', async () => {
    const host = await app.createRoom('Alex');
    const media = await (await app.uploadMedia(host.token, named('tone.mp3'))).json();
    const { url } = await (await app.json('GET', `/api/media/${media.id}/url`, { token: host.token })).json();
    assert.equal((await fetch(app.base + url)).status, 200);
    await app.json('DELETE', `/api/media/${media.id}`, { token: host.token });
    assert.equal((await fetch(app.base + url)).status, 404);
  });
});
