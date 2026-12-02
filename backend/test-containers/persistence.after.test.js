import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { client, connected, sha256 } from './helpers.js';

/*
 * Persistance, 2e moitié : l'application vient de redémarrer (la base MongoDB,
 * elle, a continué de tourner). Les comptes, bibliothèques, salons et fichiers
 * doivent être là ; ce qui vit en mémoire (état de lecture, discussion) repart
 * à zéro, comme le dit SYNC_PROTOCOL.md.
 */

const skip = process.env.TEST_PHASE === 'after' ? false : 'phase « avant redémarrage »';
const app = client();
const state = () => JSON.parse(fs.readFileSync('/state/state.json', 'utf8'));

test('après le redémarrage : la session et le mot de passe du compte sont toujours valables', { skip }, async () => {
  const { account } = state();
  const me = await app.json('GET', '/api/auth/me', { cookie: account.cookie });
  assert.equal(me.status, 200, 'l’ancien cookie de session fonctionne encore');
  const user = (await me.json()).user;
  assert.deepEqual([user.displayName, user.avatarColor], ['Éloïse', 'purple']);
  assert.equal((await app.login(account.username, account.password)).response.status, 200);
  assert.equal((await app.login(account.username, 'mauvais-mot-de-passe')).response.status, 401);
});

test('la bibliothèque (fichier envoyé et fichier local) est intacte, le fichier se relit à l’identique', { skip }, async () => {
  const { account, libraryItemId, localItemId, mp3Sha256 } = state();
  const library = await (await app.json('GET', '/api/library', { cookie: account.cookie })).json();
  assert.deepEqual(library.items.map((item) => item.id).sort(), [libraryItemId, localItemId].sort());
  assert.ok(library.usedBytes > 0);

  const room = await app.createRoom('Alex', account.cookie);
  const media = await (await app.json('POST', `/api/library/${libraryItemId}/add-to-room`, { cookie: account.cookie, token: room.token, body: {} })).json();
  const full = await app.stream(room.token, media.id);
  assert.equal(sha256(Buffer.from(await full.arrayBuffer())), mp3Sha256);
});

test('le salon existe toujours : code, jetons de participants, médias, fichier envoyé', { skip }, async () => {
  const { room, wav } = state();
  const joined = await app.joinRoom(room.code, 'Lou');
  assert.ok(joined.room.participants.length >= 3);
  const current = await app.json('GET', '/api/rooms/current', { token: room.hostJwt });
  assert.equal(current.status, 200, 'le jeton d’hôte émis avant le redémarrage reste valable');
  assert.equal((await app.json('GET', '/api/rooms/current', { token: room.samJwt })).status, 200);
  const list = await app.mediaList(room.hostJwt);
  assert.ok(list.some((media) => media.id === wav.id));
  const full = await app.stream(room.hostJwt, wav.id);
  assert.equal(sha256(Buffer.from(await full.arrayBuffer())), wav.sha256);
});

test('le jeton d’hôte (X-Host-Token) fonctionne encore : changer le code', { skip }, async () => {
  const { room } = state();
  const response = await app.json('POST', '/api/rooms/current/code', { token: room.hostJwt, headers: { 'x-host-token': room.hostToken } });
  assert.equal(response.status, 200);
});

test('ce qui vit en mémoire repart à zéro : plus de média chargé, discussion vide ; le temps réel marche', { skip }, async () => {
  const { room } = state();
  const peer = await connected(app.base, room.samJwt);
  const initial = await peer.waitFor('room:state');
  assert.equal(initial.playback, null, 'l’état de lecture est en mémoire (une seule instance du serveur)');
  assert.deepEqual(await peer.waitFor('chat:history'), []);
  assert.deepEqual((await peer.emit('chat:send', 'après le redémarrage')), { ok: true });
  peer.close();
});
