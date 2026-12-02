import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { bytesOf, client, connected, group, named, percentile, sha256, sleep, timed } from './helpers.js';

/*
 * Charge et concurrence : ce que le projet vise (salons de 2 à 10 personnes)
 * et un peu au-delà. Les seuils sont larges (ces tests tournent aussi sur des
 * machines modestes) : ils attrapent un serveur qui bloque, perd des
 * messages ou mélange des fichiers, pas une variation de quelques millisecondes.
 */

const app = client();
const opened = [];
test.afterEach(() => opened.splice(0).forEach((peer) => peer.close()));
const open = async (token) => {
  const peer = await connected(app.base, token);
  opened.push(peer);
  return peer;
};

describe('salon plein : 10 participants connectés', () => {
  test('une commande de l’un arrive aux 10 en moins de 500 ms (95e centile), dans le même ordre', async () => {
    const host = await app.createRoom('P0');
    const media = await (await app.uploadMedia(host.token, named('tone.mp3'))).json();
    const tokens = [host.token];
    for (let i = 1; i < 10; i += 1) tokens.push((await app.joinRoom(host.room.code, `P${i}`)).token);
    const peers = await Promise.all(tokens.map(open));

    // Le onzième est refusé tant que les 10 sont là.
    const eleventh = await app.json('POST', `/api/rooms/${host.room.code}/join`, { body: { name: 'Onzième' } });
    assert.equal(eleventh.status, 409);

    await peers[0].command({ type: 'load', mediaId: media.id });
    const latencies = [];
    for (let round = 0; round < 5; round += 1) {
      for (const peer of peers) peer.forget();
      const sentAt = Date.now();
      await peers[round % 10].command({ type: 'seek', position: round + 1 });
      const received = await Promise.all(
        peers.map((peer) =>
          peer.waitFor('playback:state', (state) => state.action === 'seek' && state.playback.position === round + 1).then(() => Date.now() - sentAt),
        ),
      );
      latencies.push(...received);
    }
    assert.equal(latencies.length, 50);
    assert.ok(percentile(latencies, 95) < 500, `95e centile : ${percentile(latencies, 95)} ms`);

    // Tout le monde a vu les mêmes versions, dans le même ordre.
    const versions = peers.map((peer) => peer.log.filter((e) => e.name === 'playback:state').map((e) => e.args[0].version));
    for (const list of versions) assert.deepEqual(list, [...list].sort((a, b) => a - b));
  });

  test('commandes simultanées de 10 participants : un seul état final, le même pour tous', async () => {
    const host = await app.createRoom('P0');
    const media = await (await app.uploadMedia(host.token, named('tone.mp3'))).json();
    const tokens = [host.token];
    for (let i = 1; i < 10; i += 1) tokens.push((await app.joinRoom(host.room.code, `P${i}`)).token);
    const peers = await Promise.all(tokens.map(open));
    await peers[0].command({ type: 'load', mediaId: media.id });
    await sleep(200);

    await Promise.all(peers.map((peer, i) => peer.command({ type: 'seek', position: 10 + i })));
    await sleep(800);
    const finals = peers.map((peer) => peer.log.filter((e) => e.name === 'playback:state').at(-1).args[0]);
    assert.equal(new Set(finals.map((state) => `${state.version}:${state.playback.position}`)).size, 1, 'tous voient la dernière commande reçue');
  });

  test('chacun peut écrire : 10 participants × 5 messages arrivent tous, sans perte ni mélange', async () => {
    const host = await app.createRoom('P0');
    const tokens = [host.token];
    for (let i = 1; i < 10; i += 1) tokens.push((await app.joinRoom(host.room.code, `P${i}`)).token);
    const peers = await Promise.all(tokens.map(open));
    const watcher = peers[9];
    watcher.forget();

    await Promise.all(peers.map((peer, i) => (async () => {
      for (let n = 0; n < 5; n += 1) assert.equal((await peer.emit('chat:send', `P${i}-${n}`)).ok, true);
    })()));
    await sleep(500);
    const texts = watcher.log.filter((e) => e.name === 'chat:message').map((e) => e.args[0].text);
    assert.equal(texts.length, 50);
    for (let i = 0; i < 10; i += 1) {
      assert.deepEqual(texts.filter((t) => t.startsWith(`P${i}-`)), Array.from({ length: 5 }, (_, n) => `P${i}-${n}`), 'l’ordre de chacun est gardé');
    }
  });
});

describe('envois et lectures en parallèle', () => {
  test('30 envois simultanés de formats variés : 30 médias, tous relus à l’identique', async () => {
    const host = await app.createRoom('Alex');
    const watcher = await open(host.token);
    const files = group('audio', 'video').filter((e) => e.expect === 'upload' && e.group !== 'large' && !e.file.startsWith('clip-h264-720p'));
    const jobs = Array.from({ length: 30 }, (_, i) => files[i % files.length]);

    const { value: results, ms } = await timed(() =>
      Promise.all(jobs.map((entry, i) => app.uploadMedia(host.token, entry, { title: `Envoi ${i}` }).then(async (r) => ({ status: r.status, media: await r.json(), entry })))),
    );
    assert.ok(results.every((r) => r.status === 201), results.map((r) => r.status).join());
    assert.equal(new Set(results.map((r) => r.media.id)).size, 30, 'aucun identifiant en double');
    assert.ok(ms < 30_000, `${ms} ms pour 30 envois`);
    assert.equal((await app.mediaList(host.token)).length, 30);
    assert.ok(watcher.count('media:changed') >= 1, 'le salon est prévenu');

    await Promise.all(results.map(async ({ media, entry }) => {
      const full = await app.stream(host.token, media.id);
      assert.equal(sha256(Buffer.from(await full.arrayBuffer())), sha256(bytesOf(entry)), `${entry.file} est mélangé avec un autre fichier`);
    }));
  });

  test('20 lectures partielles simultanées d’une vidéo de 35 Mo : chaque tranche est exacte', async () => {
    const host = await app.createRoom('Alex');
    const entry = named('big-video-720p-60s.mp4');
    const bytes = bytesOf(entry);
    const media = await (await app.uploadMedia(host.token, entry, {}, bytes)).json();
    const { url } = await (await app.json('GET', `/api/media/${media.id}/url`, { token: host.token })).json();

    const { ms } = await timed(() =>
      Promise.all(Array.from({ length: 20 }, async (_, i) => {
        const start = Math.floor((bytes.length / 20) * i);
        const end = Math.min(start + 1_000_000, bytes.length) - 1;
        const response = await fetch(app.base + url, { headers: { range: `bytes=${start}-${end}` } });
        assert.equal(response.status, 206);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1));
      })),
    );
    assert.ok(ms < 20_000, `${ms} ms`);
  });

  test('5 participants téléchargent en même temps le même fichier de 35 Mo : octets identiques pour tous', async () => {
    const host = await app.createRoom('Alex');
    const entry = named('big-video-720p-60s.mp4');
    const bytes = bytesOf(entry);
    const media = await (await app.uploadMedia(host.token, entry, {}, bytes)).json();
    const expected = sha256(bytes);
    const hashes = await Promise.all(Array.from({ length: 5 }, async () => sha256(Buffer.from(await (await app.stream(host.token, media.id)).arrayBuffer()))));
    assert.deepEqual(hashes, Array(5).fill(expected));
  });

  test('envoi d’un fichier de 35 Mo : accepté en moins de 30 s', async () => {
    const host = await app.createRoom('Alex');
    const { value, ms } = await timed(() => app.uploadMedia(host.token, named('big-video-720p-60s.mp4')));
    assert.equal(value.status, 201);
    assert.ok(ms < 30_000, `${ms} ms`);
  });
});

describe('le serveur reste réactif', () => {
  test('40 salons créés en même temps : 40 codes distincts', async () => {
    const rooms = await Promise.all(Array.from({ length: 40 }, (_, i) => app.createRoom(`Hôte ${i}`)));
    assert.equal(new Set(rooms.map((r) => r.room.code)).size, 40);
  });

  // bcryptjs (JavaScript pur, 12 tours) calcule sur le fil principal. Sans précaution, 12 connexions
  // simultanées retardaient TOUT le serveur de ≈ 2 s ; authService les met en file (2 calculs à la fois).
  test('pendant 12 connexions simultanées (bcrypt, coûteux), la santé du serveur répond en moins de 1,5 s', async () => {
    const accounts = await Promise.all(Array.from({ length: 12 }, () => app.register()));
    const logins = Promise.all(accounts.map((a) => app.login(a.username)));
    await sleep(50);
    const { value: health, ms } = await timed(() => app.json('GET', '/api/health'));
    assert.equal(health.status, 200);
    assert.ok(ms < 1500, `santé : ${ms} ms`);
    for (const { response } of await logins) assert.equal(response.status, 200);
  });

  test('après toute cette charge : le serveur répond encore, et un salon neuf marche de bout en bout', async () => {
    assert.equal((await app.json('GET', '/api/health')).status, 200);
    const host = await app.createRoom('Alex');
    const media = await (await app.uploadMedia(host.token, named('tone.mp3'))).json();
    const peer = await open(host.token);
    assert.deepEqual(await peer.command({ type: 'load', mediaId: media.id }), { ok: true });
  });
});
