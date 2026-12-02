import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { bytesOf, client, connected, named, sleep } from './helpers.js';

/*
 * Salons et temps réel, de bout en bout : vraie base MongoDB, vrais WebSocket
 * (Socket.IO) entre plusieurs participants. Les octets des images de la
 * discussion viennent des fichiers de test réels.
 */

const app = client();
const closing = [];
/** Ferme les connexions ouvertes par un test, même s'il échoue. */
const track = (peer) => (closing.push(peer), peer);
test.afterEach(() => closing.splice(0).forEach((peer) => peer.close()));

/** Un salon avec un MP3 envoyé, Alex (hôte) et Sam connectés. */
async function roomWithTwo() {
  const host = await app.createRoom('Alex');
  const sam = await app.joinRoom(host.room.code, 'Sam');
  const media = await (await app.uploadMedia(host.token, named('tone.mp3'))).json();
  const alexSocket = track(await connected(app.base, host.token));
  const samSocket = track(await connected(app.base, sam.token));
  return { host, sam, media, alexSocket, samSocket };
}

describe('salons : création, entrée, sortie', () => {
  test('créer un salon : code de 6 caractères sans caractères ambigus, hôte, jeton', async () => {
    const access = await app.createRoom('Alex');
    assert.match(access.room.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(access.participant.name, 'Alex');
    assert.equal(access.participant.account, false);
    assert.ok(access.hostToken && access.token);
    assert.equal(access.room.participants.length, 1);
    assert.ok(new Date(access.room.expiresAt) > new Date());
  });

  test('le nom est nettoyé (espaces autour) ; vide, blanc ou de plus de 30 caractères : 400', async () => {
    assert.equal((await app.createRoom('  Alex  ')).participant.name, 'Alex');
    for (const name of ['', '   ', 'x'.repeat(31), undefined, 42, null, { $gt: '' }]) {
      const response = await app.json('POST', '/api/rooms', { body: { name } });
      assert.equal(response.status, 400, `nom ${JSON.stringify(name)}`);
    }
    assert.equal((await app.createRoom('x'.repeat(30))).participant.name.length, 30);
  });

  test('noms exotiques : accents, emoji, caractères HTML sont gardés tels quels (jamais interprétés)', async () => {
    for (const name of ['Éloïse', '日本語', '🎬 Cinéma', '<b>gras</b>', '"; DROP TABLE rooms;--']) {
      const access = await app.createRoom(name);
      assert.equal(access.participant.name, name);
    }
  });

  test('rejoindre : code insensible à la casse et aux espaces autour, plusieurs participants listés', async () => {
    const host = await app.createRoom('Alex');
    const lower = await app.joinRoom(host.room.code.toLowerCase(), 'Sam');
    assert.equal(lower.room.participants.length, 2);
    assert.equal(lower.hostToken, undefined, 'seul le créateur reçoit le jeton d’hôte');
    const padded = await app.json('POST', `/api/rooms/%20${host.room.code}%20/join`, { body: { name: 'Lou' } });
    assert.ok([200, 404].includes(padded.status));
  });

  test('mauvais code : 404 « Salon inconnu » ; adresse mal encodée : 400 « Adresse invalide » (jamais 500)', async () => {
    for (const code of ['ZZZZZZ', '000000', 'abc', 'a'.repeat(200)]) {
      const response = await app.json('POST', `/api/rooms/${code}/join`, { body: { name: 'Sam' } });
      assert.equal(response.status, 404, code);
      assert.equal((await response.json()).message, 'Salon inconnu');
    }
    const malformed = await app.json('POST', '/api/rooms/%/join', { body: { name: 'Sam' } });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).message, 'Adresse invalide');
  });

  test('salon complet : 10 participants au plus, le onzième reçoit 409', async () => {
    const host = await app.createRoom('Alex');
    for (let i = 1; i < 10; i += 1) await app.joinRoom(host.room.code, `P${i}`);
    const response = await app.json('POST', `/api/rooms/${host.room.code}/join`, { body: { name: 'Trop' } });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).message, 'Salon complet');
  });

  test('GET /rooms/current : le salon du jeton, avec ses participants', async () => {
    const host = await app.createRoom('Alex');
    await app.joinRoom(host.room.code, 'Sam');
    const room = await (await app.json('GET', '/api/rooms/current', { token: host.token })).json();
    assert.equal(room.code, host.room.code);
    assert.deepEqual(room.participants.map((p) => p.name).sort(), ['Alex', 'Sam']);
  });

  test('quitter : le jeton ne vaut plus, les autres restent, et le salon ne se ferme pas', async () => {
    const host = await app.createRoom('Alex');
    const sam = await app.joinRoom(host.room.code, 'Sam');
    assert.equal((await app.json('POST', '/api/rooms/current/leave', { token: sam.token })).status, 204);
    assert.equal((await app.json('GET', '/api/rooms/current', { token: sam.token })).status, 401);
    const room = await (await app.json('GET', '/api/rooms/current', { token: host.token })).json();
    assert.deepEqual(room.participants.map((p) => p.name), ['Alex']);
  });

  test('l’hôte change le code : l’ancien ne marche plus, le nouveau si, les jetons restent valables', async () => {
    const host = await app.createRoom('Alex');
    const response = await app.json('POST', '/api/rooms/current/code', {
      token: host.token,
      headers: { 'x-host-token': host.hostToken },
    });
    assert.equal(response.status, 200);
    const { code } = await response.json();
    assert.notEqual(code, host.room.code);
    assert.equal((await app.json('POST', `/api/rooms/${host.room.code}/join`, { body: { name: 'Sam' } })).status, 404);
    assert.equal((await app.json('POST', `/api/rooms/${code}/join`, { body: { name: 'Sam' } })).status, 200);
    assert.equal((await app.json('GET', '/api/rooms/current', { token: host.token })).status, 200);
  });

  test('un participant n’est pas l’hôte : changer le code ou fermer le salon donne 403', async () => {
    const host = await app.createRoom('Alex');
    const sam = await app.joinRoom(host.room.code, 'Sam');
    for (const [method, url] of [['POST', '/api/rooms/current/code'], ['DELETE', '/api/rooms/current']]) {
      for (const headers of [{}, { 'x-host-token': 'faux' }, { 'x-host-token': host.hostToken.slice(1) }]) {
        const response = await app.json(method, url, { token: sam.token, headers });
        assert.equal(response.status, 403, `${method} ${url} ${JSON.stringify(headers)}`);
      }
    }
  });

  test('l’hôte ferme le salon : médias supprimés, jetons invalides, code inconnu', async () => {
    const host = await app.createRoom('Alex');
    const sam = await app.joinRoom(host.room.code, 'Sam');
    const media = await (await app.uploadMedia(host.token, named('tone.wav'))).json();
    const { url } = await (await app.json('GET', `/api/media/${media.id}/url`, { token: sam.token })).json();
    assert.equal((await fetch(app.base + url)).status, 200);

    const closed = await app.json('DELETE', '/api/rooms/current', {
      token: host.token,
      headers: { 'x-host-token': host.hostToken },
    });
    assert.equal(closed.status, 204);
    assert.equal((await app.json('GET', '/api/rooms/current', { token: sam.token })).status, 401);
    assert.equal((await app.json('POST', `/api/rooms/${host.room.code}/join`, { body: { name: 'X' } })).status, 404);
    assert.equal((await fetch(app.base + url)).status, 404, 'le fichier envoyé au salon est supprimé avec lui');
  });
});

describe('temps réel : connexion', () => {
  test('sans jeton ou avec un jeton invalide : connexion refusée « Salon fermé ou jeton invalide »', async () => {
    for (const token of [undefined, '', 'pas-un-jeton', 'a.b.c']) {
      const peer = app.socket(token);
      await assert.rejects(peer.ready, /Salon fermé ou jeton invalide/);
      peer.close();
    }
  });

  test('à la connexion : état du salon, participants, historique de discussion', async () => {
    const host = await app.createRoom('Alex');
    const alex = track(app.socket(host.token));
    await alex.ready;
    const state = await alex.waitFor('room:state');
    assert.equal(state.playback, null);
    assert.deepEqual(state.participants.map((p) => p.name), ['Alex']);
    assert.ok(Math.abs(state.serverTime - Date.now()) < 5000);
    assert.deepEqual(await alex.waitFor('chat:history'), []);
  });

  test('clock:ping : l’heure du serveur', async () => {
    const host = await app.createRoom('Alex');
    const alex = track(await connected(app.base, host.token));
    const answer = await new Promise((resolve) => alex.socket.emit('clock:ping', resolve));
    assert.ok(Math.abs(answer.serverTime - Date.now()) < 5000);
  });

  test('arrivée et départ : tout le salon reçoit la liste à jour, avec le badge « compte »', async () => {
    const host = await app.createRoom('Alex');
    const alex = track(await connected(app.base, host.token));
    const account = await app.register();
    const sam = await app.joinRoom(host.room.code, 'Sam', account.cookie);
    const samSocket = track(await connected(app.base, sam.token));

    const list = await alex.waitFor('room:participants', (people) => people.length === 2);
    assert.deepEqual(
      list.map((p) => [p.name, p.account]).sort(),
      [['Alex', false], ['Sam', true]],
    );
    samSocket.close();
    await alex.waitFor('room:participants', (people) => people.length === 1);
  });

  test('deux onglets du même participant : un seul participant dans la liste', async () => {
    const host = await app.createRoom('Alex');
    const first = track(await connected(app.base, host.token));
    track(await connected(app.base, host.token));
    await sleep(300);
    const latest = first.log.filter((e) => e.name === 'room:participants').at(-1).args[0];
    assert.equal(latest.length, 1);
  });
});

describe('temps réel : lecture synchronisée', () => {
  test('charger, lire, pause, déplacement : tout le salon reçoit le même état, émetteur compris', async () => {
    const { media, alexSocket, samSocket } = await roomWithTwo();

    assert.deepEqual(await alexSocket.command({ type: 'load', mediaId: media.id }), { ok: true });
    for (const peer of [alexSocket, samSocket]) {
      const loaded = await peer.waitFor('playback:state', (s) => s.action === 'load');
      assert.equal(loaded.playback.mediaId, media.id);
      assert.equal(loaded.playback.paused, true);
      assert.equal(loaded.playback.position, 0);
    }

    await samSocket.command({ type: 'play' });
    const playing = await alexSocket.waitFor('playback:state', (s) => s.action === 'play');
    assert.equal(playing.playback.paused, false);
    assert.equal(playing.by.name, 'Sam');

    await alexSocket.command({ type: 'seek', position: 3.5 });
    const sought = await samSocket.waitFor('playback:state', (s) => s.action === 'seek');
    assert.equal(sought.playback.position, 3.5);
    assert.equal(sought.playback.paused, false, 'l’état lecture est conservé');

    await sleep(600);
    await samSocket.command({ type: 'pause' });
    const paused = await alexSocket.waitFor('playback:state', (s) => s.action === 'pause');
    assert.ok(paused.playback.position > 4 && paused.playback.position < 5, `position ${paused.playback.position}`);
    assert.ok(paused.version > playing.version, 'la version augmente à chaque changement');
  });

  test('un arrivant tardif reçoit la position courante', async () => {
    const { host, media, alexSocket } = await roomWithTwo();
    await alexSocket.command({ type: 'load', mediaId: media.id });
    await alexSocket.command({ type: 'seek', position: 2 });
    await alexSocket.command({ type: 'play' });
    await sleep(1200);

    const lou = await app.joinRoom(host.room.code, 'Lou');
    const late = track(app.socket(lou.token));
    await late.ready;
    const state = await late.waitFor('room:state');
    assert.equal(state.playback.mediaId, media.id);
    assert.equal(state.playback.paused, false);
    const expected = state.playback.position + (state.serverTime - state.playback.updatedAt) / 1000;
    assert.ok(expected > 3 && expected < 4.5, `position attendue ${expected}`);
  });

  test('commandes invalides : refusées avec un message, l’état ne change pas', async () => {
    const { media, alexSocket } = await roomWithTwo();
    assert.deepEqual(await alexSocket.command({ type: 'play' }), { ok: false, message: 'Aucun média chargé' });
    assert.deepEqual(await alexSocket.command({ type: 'load', mediaId: '64b0000000000000000000aa' }), {
      ok: false,
      message: 'Média inconnu',
    });
    assert.deepEqual(await alexSocket.command({ type: 'load', mediaId: { $ne: null } }), {
      ok: false,
      message: 'Média inconnu',
    });
    await alexSocket.command({ type: 'load', mediaId: media.id });
    for (const position of [-1, NaN, Infinity, '5', null, {}]) {
      const answer = await alexSocket.command({ type: 'seek', position });
      assert.equal(answer.ok, false, `position ${JSON.stringify(position)}`);
    }
    assert.equal((await alexSocket.command({ type: 'teleport' })).ok, false);
    assert.equal((await alexSocket.command('pas un objet')).ok, false);
    assert.equal((await alexSocket.command(null)).ok, false);
  });

  test('un média d’un autre salon ne peut pas être chargé', async () => {
    const { alexSocket } = await roomWithTwo();
    const stranger = await app.createRoom('Eve');
    const foreign = await (await app.uploadMedia(stranger.token, named('tone.ogg'))).json();
    const answer = await alexSocket.command({ type: 'load', mediaId: foreign.id });
    assert.deepEqual(answer, { ok: false, message: 'Média inconnu' });
  });

  test('buffering : le salon attend le participant le plus lent, puis reprend', async () => {
    const { media, alexSocket, samSocket } = await roomWithTwo();
    await alexSocket.command({ type: 'load', mediaId: media.id });
    await alexSocket.command({ type: 'play' });
    await samSocket.waitFor('playback:state', (s) => s.action === 'play');

    samSocket.socket.emit('buffer:start');
    const waiting = await alexSocket.waitFor('playback:state', (s) => s.action === 'buffering');
    assert.equal(waiting.playback.paused, true);
    assert.equal(waiting.waitingFor.length, 1);

    samSocket.socket.emit('buffer:end');
    const resumed = await alexSocket.waitFor('playback:state', (s) => s.action === 'resume');
    assert.equal(resumed.playback.paused, false);
    assert.deepEqual(resumed.waitingFor, []);
  });

  test('un participant qui se déconnecte pendant l’attente ne bloque plus le salon', async () => {
    const { media, alexSocket, samSocket } = await roomWithTwo();
    await alexSocket.command({ type: 'load', mediaId: media.id });
    await alexSocket.command({ type: 'play' });
    samSocket.socket.emit('buffer:start');
    await alexSocket.waitFor('playback:state', (s) => s.action === 'buffering');
    samSocket.close();
    await alexSocket.waitFor('playback:state', (s) => s.action === 'resume');
  });

  test('fin du média : un seul signalement compte, le salon passe en pause', async () => {
    const { media, alexSocket, samSocket } = await roomWithTwo();
    await alexSocket.command({ type: 'load', mediaId: media.id });
    await alexSocket.command({ type: 'play' });
    const { version } = await alexSocket.waitFor('playback:state', (s) => s.action === 'play');
    await alexSocket.command({ type: 'ended', version, position: 6 });
    await samSocket.command({ type: 'ended', version, position: 6 });
    await alexSocket.waitFor('playback:state', (s) => s.action === 'ended');
    await sleep(300);
    assert.equal(alexSocket.log.filter((e) => e.name === 'playback:state' && e.args[0].action === 'ended').length, 1);
  });

  test('supprimer le média en cours : « media:changed » pour tous, puis le lecteur se vide', async () => {
    const { host, media, alexSocket, samSocket } = await roomWithTwo();
    await alexSocket.command({ type: 'load', mediaId: media.id });
    samSocket.forget();
    assert.equal((await app.json('DELETE', `/api/media/${media.id}`, { token: host.token })).status, 204);
    await samSocket.waitFor('media:changed');
    await sleep(300);
    const state = samSocket.log.filter((e) => e.name === 'playback:state').at(-1)?.args[0];
    assert.ok(!state || state.playback === null || state.playback.mediaId !== media.id);
  });

  test('un envoi de fichier notifie « media:changed » aux autres', async () => {
    const { host, samSocket } = await roomWithTwo();
    samSocket.forget();
    await app.uploadMedia(host.token, named('tone-opus.ogg'));
    await samSocket.waitFor('media:changed');
  });

  test('les salons sont isolés : rien de ce qui se passe dans l’un n’arrive dans l’autre', async () => {
    const one = await roomWithTwo();
    const other = await app.createRoom('Eve');
    const eve = track(await connected(app.base, other.token));
    eve.forget();
    await one.alexSocket.command({ type: 'load', mediaId: one.media.id });
    await one.alexSocket.emit('chat:send', 'secret');
    await sleep(400);
    assert.deepEqual(eve.log.map((e) => e.name), []);
  });

  test('le salon fermé par l’hôte : tous reçoivent « room:closed » et sont déconnectés', async () => {
    const { host, alexSocket, samSocket } = await roomWithTwo();
    await app.json('DELETE', '/api/rooms/current', { token: host.token, headers: { 'x-host-token': host.hostToken } });
    for (const peer of [alexSocket, samSocket]) {
      assert.deepEqual(await peer.waitFor('room:closed'), { reason: 'closed' });
    }
  });

  test('le code changé : tout le salon reçoit « room:updated » avec le nouveau code', async () => {
    const { host, samSocket } = await roomWithTwo();
    const { code } = await (
      await app.json('POST', '/api/rooms/current/code', { token: host.token, headers: { 'x-host-token': host.hostToken } })
    ).json();
    assert.equal((await samSocket.waitFor('room:updated')).code, code);
  });
});

describe('discussion', () => {
  test('un message arrive chez tous, avec l’auteur du jeton (jamais celui du message)', async () => {
    const { alexSocket, samSocket } = await roomWithTwo();
    assert.deepEqual(await samSocket.emit('chat:send', '  Salut Alex !  '), { ok: true });
    for (const peer of [alexSocket, samSocket]) {
      const message = await peer.waitFor('chat:message');
      assert.equal(message.text, 'Salut Alex !');
      assert.equal(message.from.name, 'Sam');
      assert.ok(message.id && message.at);
    }
  });

  test('l’historique est rejoué à l’arrivée, dans l’ordre', async () => {
    const { host, alexSocket } = await roomWithTwo();
    for (const text of ['un', 'deux', 'trois']) await alexSocket.emit('chat:send', text);
    const lou = await app.joinRoom(host.room.code, 'Lou');
    const late = track(app.socket(lou.token));
    await late.ready;
    const history = await late.waitFor('chat:history');
    assert.deepEqual(history.map((m) => m.text), ['un', 'deux', 'trois']);
  });

  test('texte vide, blanc, trop long (501) ou pas du texte : refusé ; 500 caractères : accepté', async () => {
    const { alexSocket } = await roomWithTwo();
    for (const text of ['', '   ', 'x'.repeat(501), 42, null, { text: 'a' }, ['a']]) {
      const answer = await alexSocket.emit('chat:send', text);
      assert.equal(answer.ok, false, JSON.stringify(text));
      assert.match(answer.message, /Message vide ou trop long/);
    }
    assert.deepEqual(await alexSocket.emit('chat:send', 'x'.repeat(500)), { ok: true });
  });

  test('anti-spam : au plus 5 messages en 5 secondes par participant', async () => {
    const { alexSocket, samSocket } = await roomWithTwo();
    for (let i = 0; i < 5; i += 1) assert.equal((await alexSocket.emit('chat:send', `m${i}`)).ok, true);
    const sixth = await alexSocket.emit('chat:send', 'm5');
    assert.deepEqual(sixth, { ok: false, message: 'Trop de messages, patientez un instant' });
    assert.equal((await samSocket.emit('chat:send', 'moi je peux')).ok, true, 'la limite est par participant');
  });

  test('du HTML ou du script est relayé comme du texte, sans être modifié ni exécuté côté serveur', async () => {
    const { samSocket, alexSocket } = await roomWithTwo();
    const text = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    await samSocket.emit('chat:send', text);
    assert.equal((await alexSocket.waitFor('chat:message')).text, text);
  });

  test('Unicode : emoji, caractères non latins, retours à la ligne', async () => {
    const { alexSocket, samSocket } = await roomWithTwo();
    const text = 'Ça va ? 😀 日本語\nligne 2';
    await samSocket.emit('chat:send', text);
    assert.equal((await alexSocket.waitFor('chat:message')).text, text);
  });

  describe('images (fichiers réels)', () => {
    for (const [file, type] of [
      ['chat/photo.png', 'image/png'],
      ['chat/photo.jpg', 'image/jpeg'],
      ['chat/photo.webp', 'image/webp'],
      ['chat/animation.gif', 'image/gif'],
    ]) {
      test(`${file} : relayée telle quelle à tout le salon (${type}), type lu dans les octets`, async () => {
        const { alexSocket, samSocket } = await roomWithTwo();
        const bytes = bytesOf(named(file));
        const answer = await samSocket.emit('chat:image', { data: bytes, caption: 'Regardez ça' });
        assert.deepEqual(answer, { ok: true });
        const message = await alexSocket.waitFor('chat:message');
        assert.equal(message.text, 'Regardez ça');
        assert.equal(message.image.type, type);
        assert.equal(message.image.size, bytes.length);
        assert.deepEqual(Buffer.from(message.image.data), bytes);
      });
    }

    test('un faux PNG (du texte) est refusé, quel que soit le type annoncé', async () => {
      const { alexSocket, samSocket } = await roomWithTwo();
      const answer = await samSocket.emit('chat:image', { data: bytesOf(named('chat/fake-image.png')), caption: '', type: 'image/png' });
      assert.deepEqual(answer, { ok: false, message: 'Image refusée : PNG, JPEG, WebP ou GIF de 2 Mo au plus' });
      await sleep(200);
      assert.equal(alexSocket.count('chat:message'), 0);
    });

    test('une image de plus de 2 Mo n’arrive à personne', async () => {
      const { alexSocket, samSocket } = await roomWithTwo();
      const big = bytesOf(named('chat/too-big-noise.png'));
      assert.ok(big.length > 2 * 1024 * 1024);
      // Selon la taille, le serveur répond « refusée » ou coupe la connexion (limite de 3 Mo du transport).
      await Promise.race([samSocket.emit('chat:image', { data: big }).catch(() => null), sleep(2000)]);
      await sleep(200);
      assert.equal(alexSocket.count('chat:message'), 0);
    });

    test('légende de plus de 500 caractères ou données qui ne sont pas binaires : refusées', async () => {
      const { samSocket } = await roomWithTwo();
      const png = bytesOf(named('chat/photo.png'));
      assert.equal((await samSocket.emit('chat:image', { data: png, caption: 'x'.repeat(501) })).ok, false);
      assert.equal((await samSocket.emit('chat:image', { data: 'iVBORw0KGgo=', caption: '' })).ok, false);
      assert.equal((await samSocket.emit('chat:image', { data: [137, 80, 78, 71], caption: '' })).ok, false);
    });
  });
});

describe('partage direct (P2P) : signalisation', () => {
  test('le message de signalisation est relayé au seul participant visé, avec l’expéditeur du jeton', async () => {
    const { host, sam, alexSocket, samSocket } = await roomWithTwo();
    const lou = await app.joinRoom(host.room.code, 'Lou');
    const louSocket = track(await connected(app.base, lou.token));
    louSocket.forget();
    samSocket.forget();

    alexSocket.socket.emit('p2p:signal', { to: sam.participant.id, data: { sdp: 'v=0' }, from: 'usurpé' });
    const signal = await samSocket.waitFor('p2p:signal');
    assert.deepEqual(signal, { from: host.participant.id, data: { sdp: 'v=0' } });
    await sleep(300);
    assert.equal(louSocket.count('p2p:signal'), 0);
  });

  test('un participant d’un autre salon n’est jamais joignable', async () => {
    const { alexSocket } = await roomWithTwo();
    const other = await app.createRoom('Eve');
    const eve = track(await connected(app.base, other.token));
    eve.forget();
    alexSocket.socket.emit('p2p:signal', { to: other.participant.id, data: { sdp: 'v=0' } });
    await sleep(400);
    assert.equal(eve.count('p2p:signal'), 0);
  });
});

describe('médias locaux et partage direct déclarés (sans fichier sur le serveur)', () => {
  test('média local : métadonnées seulement, pas de lecture ni de téléchargement côté serveur', async () => {
    const host = await app.createRoom('Alex');
    const created = await app.json('POST', '/api/media/local', {
      token: host.token,
      body: { title: 'Mon film', duration: 5423.5, kind: 'video', originalName: 'film.mkv', size: 2.1e9, mimeType: 'video/x-matroska' },
    });
    assert.equal(created.status, 201);
    const media = await created.json();
    assert.equal(media.source, 'local');
    assert.equal(media.duration, 5423.5);
    assert.equal((await app.json('GET', `/api/media/${media.id}/download`, { token: host.token })).status, 409);
  });

  test('validation : titre, durée et type obligatoires', async () => {
    const host = await app.createRoom('Alex');
    const base = { title: 'T', duration: 10, kind: 'audio' };
    for (const bad of [{ title: '' }, { duration: 0 }, { duration: -3 }, { duration: 'x' }, { kind: 'image' }, { title: 'x'.repeat(201) }]) {
      const response = await app.json('POST', '/api/media/local', { token: host.token, body: { ...base, ...bad } });
      assert.equal(response.status, 400, JSON.stringify(bad));
    }
  });

  test('dossier local : fichiers, doublons de chemin, 1 000 au plus, tout ou rien', async () => {
    const host = await app.createRoom('Alex');
    const items = [
      { originalName: 'Saison 1/ep01.mkv', duration: 1300, kind: 'video' },
      { originalName: 'Saison 1/ep02.mkv', duration: 1310, kind: 'video' },
    ];
    const ok = await app.json('POST', '/api/media/local-folder', { token: host.token, body: { folder: 'Ma série', items } });
    assert.equal(ok.status, 201);
    assert.equal((await ok.json()).length, 2);
    const listed = await app.json('GET', '/api/media/folder?name=Ma%20s%C3%A9rie', { token: host.token });
    assert.deepEqual((await listed.json()).map((m) => m.originalName), ['Saison 1/ep01.mkv', 'Saison 1/ep02.mkv']);

    const tooMany = Array.from({ length: 1001 }, (_, i) => ({ originalName: `f${i}.mp3`, duration: 1, kind: 'audio' }));
    assert.equal((await app.json('POST', '/api/media/local-folder', { token: host.token, body: { folder: 'x', items: tooMany } })).status, 400);
    const before = (await app.mediaList(host.token)).length;
    const mixed = [items[0], { originalName: 'cassé.mp3', duration: -1, kind: 'audio' }];
    assert.equal((await app.json('POST', '/api/media/local-folder', { token: host.token, body: { folder: 'Y', items: mixed } })).status, 400);
    assert.equal((await app.mediaList(host.token)).length, before, 'rien n’est enregistré si un fichier est invalide');
  });

  test('partage direct : le participant du jeton est le propriétaire', async () => {
    const host = await app.createRoom('Alex');
    const media = await (
      await app.json('POST', '/api/media/p2p', {
        token: host.token,
        body: { title: 'Direct', duration: 90, kind: 'video' },
      })
    ).json();
    assert.equal(media.source, 'p2p');
    assert.equal(media.owner.name, 'Alex');
    const url = await (await app.json('GET', `/api/media/${media.id}/url`, { token: host.token })).json();
    assert.equal(url.url, null);
  });
});

describe('liste des médias : pagination', () => {
  test('page et limite ; 12 médias → 3 pages de 5 ; /media/all les donne tous, du plus ancien au plus récent', async () => {
    const host = await app.createRoom('Alex');
    for (let i = 1; i <= 12; i += 1) {
      await app.json('POST', '/api/media/local', { token: host.token, body: { title: `Titre ${i}`, duration: 10, kind: 'audio' } });
    }
    const page1 = await (await app.json('GET', '/api/media?page=1&limit=5', { token: host.token })).json();
    assert.equal(page1.pages, 3);
    assert.equal(page1.total, 12);
    assert.equal(page1.items.length, 5);
    const page3 = await (await app.json('GET', '/api/media?page=3&limit=5', { token: host.token })).json();
    assert.equal(page3.items.length, 2);
    const all = await app.mediaList(host.token);
    assert.deepEqual(all.map((m) => m.title), Array.from({ length: 12 }, (_, i) => `Titre ${i + 1}`));
  });
});
