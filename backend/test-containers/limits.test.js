import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { PASSWORD, STRICT_APP_URL, bytesOf, client, named, unique } from './helpers.js';

/*
 * Limites de production, sur l'application « stricte » (docker/compose.test.yml) :
 * 10 salons créés par heure, 10 codes erronés par 10 minutes, 5 inscriptions par
 * heure, 10 connexions ratées par 15 minutes, et une bibliothèque de 30 Mo.
 *
 * Les compteurs sont par adresse IP et vivent en mémoire du serveur : tous les
 * tests de ce fichier partagent donc la même « adresse ». Ils s'exécutent dans
 * l'ordre, chacun sur son propre compteur, et le serveur est recréé à chaque
 * lancement (run-tests.mjs).
 */

const app = client(STRICT_APP_URL);
const QUOTA_MB = Number(process.env.STRICT_QUOTA_MB ?? 30);
let accountsCreated = 0;
let roomsCreated = 0;

const register = async (username = unique('lim')) => {
  const account = await app.register(username);
  accountsCreated += 1;
  return account;
};

describe('quota de la bibliothèque (30 Mo par compte)', { concurrency: false }, () => {
  test('un fichier qui tient est gardé ; le suivant, qui dépasse, est refusé (413) sans rien garder', async () => {
    const { cookie } = await register();
    const big = named('long-music-8min.wav'); // ≈ 20 Mo
    const bytes = bytesOf(big);
    assert.ok(bytes.length < QUOTA_MB * 1024 * 1024 && bytes.length * 2 > QUOTA_MB * 1024 * 1024);

    const first = await app.uploadLibrary(cookie, big, {}, bytes);
    assert.equal(first.status, 201);
    const item = await first.json();
    const before = await (await app.json('GET', '/api/library', { cookie })).json();
    assert.equal(before.usedBytes, bytes.length);
    assert.equal(before.quotaBytes, QUOTA_MB * 1024 * 1024);

    const second = await app.uploadLibrary(cookie, big, {}, bytes);
    assert.equal(second.status, 413);
    assert.equal((await second.json()).message, `Bibliothèque pleine (${QUOTA_MB} Mo par compte) : supprimez des éléments`);
    const after = await (await app.json('GET', '/api/library', { cookie })).json();
    assert.equal(after.total, 1, 'le refus ne laisse aucun élément');
    assert.equal(after.usedBytes, bytes.length);

    // Supprimer libère la place.
    assert.equal((await app.json('DELETE', `/api/library/${item.id}`, { cookie, body: {} })).status, 204);
    assert.equal((await (await app.json('GET', '/api/library', { cookie })).json()).usedBytes, 0);
    assert.equal((await app.uploadLibrary(cookie, big, {}, bytes)).status, 201, 'la place libérée est réutilisable');
  });

  test('un fichier plus gros que le quota entier (35 Mo) est refusé d’emblée', async () => {
    const { cookie } = await register();
    const response = await app.uploadLibrary(cookie, named('big-video-720p-60s.mp4'));
    assert.equal(response.status, 413);
    assert.equal((await (await app.json('GET', '/api/library', { cookie })).json()).total, 0);
  });

  test('les fichiers locaux (métadonnées) ne comptent pas dans le quota, même nombreux ; les quotas sont par compte', async () => {
    const { cookie } = await register();
    for (let i = 0; i < 15; i += 1) {
      const declared = await app.json('POST', '/api/library/local', {
        cookie, body: { title: `Gros ${i}`, duration: 7200, kind: 'video', originalName: `film${i}.mkv`, size: 5e9 },
      });
      assert.equal(declared.status, 201);
    }
    assert.equal((await (await app.json('GET', '/api/library', { cookie })).json()).usedBytes, 0);
    assert.equal((await app.uploadLibrary(cookie, named('long-music-8min.wav'))).status, 201);
  });
});

describe('inscriptions : 5 par heure et par adresse', { concurrency: false }, () => {
  test('la sixième est refusée (429) avec un message clair', async () => {
    let blocked;
    for (let attempt = 0; attempt < 8 && !blocked; attempt += 1) {
      const response = await app.json('POST', '/api/auth/register', { body: { username: unique('lim'), password: PASSWORD } });
      if (response.status === 429) blocked = response;
      else assert.equal(response.status, 201);
      if (response.status === 201) accountsCreated += 1;
    }
    assert.ok(blocked, 'une limite doit finir par s’appliquer');
    assert.equal(accountsCreated, 5, 'exactement 5 inscriptions passent');
    assert.equal((await blocked.json()).message, "Trop d'inscriptions depuis cette adresse, réessayez plus tard");
  });
});

describe('connexions ratées : 10 par 15 minutes', { concurrency: false }, () => {
  test('après 10 échecs, même le bon mot de passe est refusé (429) un moment', async () => {
    const { username } = await app.register(unique('lock')).catch(() => ({ username: null }));
    // Les inscriptions sont épuisées (test précédent) : on cible alors un pseudo quelconque.
    const target = username ?? unique('cible');
    const statuses = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await app.login(target, `mauvais-mot-de-passe-${i}`)).response.status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401), 'les 10 premiers échecs sont de simples 401');
    assert.deepEqual(statuses.slice(10), [429, 429]);
    const response = await app.login(target, PASSWORD);
    assert.equal(response.response.status, 429, 'le bon mot de passe ne passe pas pendant le blocage');
    assert.equal((await response.response.json()).message, 'Trop de tentatives de connexion, réessayez dans quelques minutes');
  });
});

describe('codes de salon erronés : 10 par 10 minutes ; salons créés : 10 par heure', { concurrency: false }, () => {
  test('après 10 codes erronés, les entrées sont bloquées (429), même avec le bon code', async () => {
    const host = await app.createRoom('Alex');
    roomsCreated += 1;
    const wrong = [];
    for (let i = 0; i < 11; i += 1) {
      wrong.push((await app.json('POST', `/api/rooms/ZZZZ${String(i).padStart(2, '2')}/join`, { body: { name: 'Pirate' } })).status);
    }
    assert.deepEqual(wrong.slice(0, 10), Array(10).fill(404));
    assert.equal(wrong[10], 429);
    const valid = await app.json('POST', `/api/rooms/${host.room.code}/join`, { body: { name: 'Sam' } });
    assert.equal(valid.status, 429, 'la force brute des codes est stoppée, même pour un bon code');
    assert.equal((await valid.json()).message, 'Trop de tentatives, réessayez plus tard');
  });

  test('la onzième création de salon de l’heure est refusée (429)', async () => {
    let blocked;
    for (let i = 0; i < 15 && !blocked; i += 1) {
      const response = await app.json('POST', '/api/rooms', { body: { name: 'Alex' } });
      if (response.status === 429) blocked = response;
      else {
        assert.equal(response.status, 201);
        roomsCreated += 1;
      }
    }
    assert.ok(blocked);
    assert.equal(roomsCreated, 10, 'exactement 10 salons par heure');
    assert.equal((await blocked.json()).message, 'Trop de salons créés, réessayez plus tard');
  });

  test('les routes qui ne sont pas limitées continuent de répondre pendant les blocages', async () => {
    assert.equal((await app.json('GET', '/api/health')).status, 200);
    assert.equal((await app.json('GET', '/api/auth/me')).status, 401);
  });
});
