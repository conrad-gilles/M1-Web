import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { bytesOf, client, connected, named, sha256, unique } from './helpers.js';

/*
 * Persistance, 1re moitié : on crée un compte, une bibliothèque, un salon avec
 * des médias, et on note tout dans /state. run-tests.mjs redémarre ensuite
 * l'application ; persistence.after.test.js vérifie que rien n'a été perdu.
 */

const skip = process.env.TEST_PHASE === 'after' ? 'phase « après redémarrage »' : false;
const app = client();

test('avant le redémarrage : compte, bibliothèque, salon, médias et discussion', { skip }, async () => {
  const account = await app.register(unique('persist'));
  await app.json('PATCH', '/api/auth/me', { cookie: account.cookie, body: { displayName: 'Éloïse', avatarColor: 'purple' } });
  const libraryItem = await (await app.uploadLibrary(account.cookie, named('tone.mp3'), { title: 'Gardé' })).json();
  const local = await (
    await app.json('POST', '/api/library/local', {
      cookie: account.cookie,
      body: { title: 'Film local', duration: 5400, kind: 'video', originalName: 'film.mkv', size: 2e9 },
    })
  ).json();

  const host = await app.createRoom('Alex', account.cookie);
  const sam = await app.joinRoom(host.room.code, 'Sam');
  const wav = await (await app.uploadMedia(host.token, named('tone.wav'))).json();
  await app.json('POST', `/api/library/${libraryItem.id}/add-to-room`, { cookie: account.cookie, token: host.token, body: {} });

  const alex = await connected(app.base, host.token);
  await alex.command({ type: 'load', mediaId: wav.id });
  await alex.emit('chat:send', 'message avant le redémarrage');
  alex.close();

  fs.writeFileSync(
    '/state/state.json',
    JSON.stringify({
      account: { username: account.username, password: account.password, cookie: account.cookie },
      libraryItemId: libraryItem.id,
      localItemId: local.id,
      room: { code: host.room.code, hostToken: host.hostToken, hostJwt: host.token, samJwt: sam.token },
      wav: { id: wav.id, sha256: sha256(bytesOf(named('tone.wav'))) },
      mp3Sha256: sha256(bytesOf(named('tone.mp3'))),
    }),
  );
  assert.ok(fs.existsSync('/state/state.json'));
});
